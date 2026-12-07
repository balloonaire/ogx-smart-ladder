'use strict';
(function(){
 const normalized=value=>String(value??'').trim().toLowerCase().replace(/\s+/g,' ');
 const names=value=>String(value??'').split('/').map(name=>name.trim()).filter(Boolean);
 const scorePair=value=>{
  const found=/^(\d{1,3})\s*[-–—:]\s*(\d{1,3})$/.exec(String(value??'').trim());
  return found?found.slice(1).map(Number):null;
 };
 function parseTable(rows){
  let columns=null;
  const matches=[];
  let skipped=0;
  for(const row of rows){
   const headers=row.map(normalized);
   if(headers.includes('court')&&headers.includes('team a')&&headers.includes('team b')&&headers.includes('final score')){
    columns=headers;
    continue;
   }
   if(!columns||!row.some(value=>normalized(value)))continue;
   const get=key=>row[columns.indexOf(key)];
   const court=String(get('court')??'').trim().replace(/^court\s+/i,'');
   const teams=[names(get('team a')),names(get('team b'))];
   const scores=scorePair(get('final score'));
   const label=normalized(get('winner'));
   const resultOnly=normalized(get('final score'))==='win only'&&['team a','team b'].includes(label);
   const distinct=new Set(teams.flat().map(normalized));
   if(!court||(!scores&&!resultOnly)||(scores&&scores[0]===scores[1])||
      ![1,2].includes(teams[0].length)||teams[0].length!==teams[1].length||distinct.size!==teams.flat().length||
      teams.flat().some(name=>name.length>40)){
    skipped++;
    continue;
   }
   const date=String(get('date')??'').trim();
   const endedAt=/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(date)?Date.parse(date):NaN;
   matches.push({court,teams,scores:scores??[0,0],winner:resultOnly?Number(label==='team b'):Number(scores[1]>scores[0]),resultOnly,endedAt:Number.isFinite(endedAt)?endedAt:null});
  }
  return {matches,skipped};
 }
 async function excelRows(bytes){
  const xlsx=await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm');
  const workbook=xlsx.read(bytes,{type:'array',cellDates:true});
  return workbook.SheetNames.map(name=>xlsx.utils.sheet_to_json(workbook.Sheets[name],{header:1,defval:'',raw:false,dateNF:'yyyy-mm-dd'}));
 }
 function pdfTable(items){
  const lines=[];
  for(const item of items){
   if(!item.str?.trim())continue;
   const [, , , ,x,y]=item.transform;
   let line=lines.find(entry=>Math.abs(entry.y-y)<2);
   if(!line){line={y,cells:[]};lines.push(line);}
   line.cells.push({x,text:item.str.trim()});
  }
  const rows=[];
  let starts=null;
  for(const {cells} of lines.sort((a,b)=>b.y-a.y)){
   cells.sort((a,b)=>a.x-b.x);
   const labels=cells.map(cell=>normalized(cell.text));
   const headers=['court','team a','final score','team b','winner'];
   if(headers.every(header=>labels.includes(header))){
    starts=headers.map(header=>cells[labels.indexOf(header)].x);
    rows.push(headers);
    continue;
   }
   if(!starts)continue;
   const row=starts.map(()=>[]);
   for(const cell of cells){
    const column=starts.findLastIndex(x=>cell.x>=x-2);
    if(column>=0)row[column].push(cell.text);
   }
   const values=row.map(parts=>parts.join(' '));
   if(/^team [ab]$/i.test(values[4]))rows.push(values);
  }
  return rows;
 }
 async function pdfRows(bytes){
  const root='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
  const pdf=await import(root+'pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc=root+'pdf.worker.min.mjs';
  const document=await pdf.getDocument({data:bytes,isEvalSupported:false}).promise;
  try{
   const sheets=[];
   for(let page=1;page<=document.numPages;page++)sheets.push(pdfTable((await (await document.getPage(page)).getTextContent()).items));
   return sheets;
  }finally{await document.destroy();}
 }
 function importKey(match){
  const teamKey=match.teams.map((team,index)=>[team.map(normalized).sort(),match.scores[index],match.winner===index]);
  return JSON.stringify([normalized(match.court),Boolean(match.resultOnly),teamKey.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
 }
 function newMatches(matches){
  const seen=new Map();
  const mark=match=>{
   const key=importKey(match),time=match.endedAt??null;
   const times=seen.get(key)??[];
   if(times.some(previous=>previous===null||time===null||previous===time))return false;
   times.push(time);
   seen.set(key,times);
   return true;
  };
  state.history.forEach(mark);
  return matches.filter(mark);
 }
 let ocrEngine;
 function loadImageReader(){
  ocrEngine??=new Promise((resolve,reject)=>{
   const script=document.createElement('script');
   script.src='https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';
   script.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(Error('Image reader unavailable'));
   script.onerror=()=>reject(Error('Image reader unavailable'));
   document.head.append(script);
  }).catch(error=>{ocrEngine=null;throw error;});
  return ocrEngine;
 }
 function imageSuggestions(text){
  const courts=[...new Set(Array.from(text.matchAll(/\bCourt[ \t]+#?(\d+)\b/gi),match=>match[1]))];
  const scores=[...new Set(Array.from(text.matchAll(/(?<![\d-])\d{1,3}[ \t]*[–—-][ \t]*\d{1,3}(?![\d-])/g),match=>scorePair(match[0]).join('–')))];
  return {court:courts.length===1?courts[0]:'',score:scores.length===1?scores[0]:''};
 }
 const imageEditor=$('imageMatchEditor'),image=$('pastGamesImage'),imageForm=$('imageMatchForm');
 const imageStatus=$('imageReadStatus'),imageText=$('imageReadText'),imageTextPanel=$('imageTextPanel');
 let imageUrl;
 function resetImage(){
  imageEditor.hidden=true;
  image.removeAttribute('src');
  if(imageUrl)URL.revokeObjectURL(imageUrl);
  imageUrl=null;
  imageForm.reset();
  imageStatus.textContent='';
  imageText.textContent='';
  imageTextPanel.hidden=true;
 }
 async function readImage(file,request){
  imageUrl=URL.createObjectURL(file);
  image.src=imageUrl;
  imageEditor.hidden=false;
  imageStatus.textContent='Reading text… You can enter results while this runs.';
  try{
   const reader=await loadImageReader();
   const {data}=await reader.recognize(file,'eng');
   if(request!==selection||!dialog.open)return;
   imageText.textContent=data.text.trim();
   imageTextPanel.hidden=!imageText.textContent;
   for(const [field,value] of Object.entries(imageSuggestions(data.text))){
    if(!imageForm.elements[field].value)imageForm.elements[field].value=value;
   }
   imageStatus.textContent='Check the image and enter the team names. Verify any suggested court and score.';
  }catch{
   if(request===selection&&dialog.open)imageStatus.textContent='Text recognition is unavailable. Enter the result using the image above.';
  }
 }
 const dialog=$('pastGamesDialog'),fileInput=$('pastGamesFile'),status=$('pastGamesStatus'),preview=$('pastGamesPreview'),commit=$('confirmPastGames');
 let pending=[],selection=0;
 $('pastGamesBtn').addEventListener('click',()=>{
  resetImage();pending=[];selection++;fileInput.value='';status.textContent='';preview.innerHTML='';commit.disabled=true;
  dialog.showModal();
 });
 fileInput.addEventListener('change',async()=>{
  const request=++selection,file=fileInput.files[0];
  resetImage();pending=[];preview.innerHTML='';commit.disabled=true;
  if(!file){status.textContent='Choose a file to preview.';return;}
  if(/\.(png|jpe?g|webp|bmp)$/i.test(file.name)){
   status.textContent='Add each completed result to the preview, then select Add matches.';
   await readImage(file,request);
   return;
  }
  status.textContent='Reading matches…';
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());
   const tables=await (/\.pdf$/i.test(file.name)?pdfRows(bytes):excelRows(bytes));
   if(request!==selection||!dialog.open)return;
   const parsed=tables.map(parseTable);
   const rows=parsed.flatMap(table=>table.matches);
   pending=newMatches(rows);
   const skipped=parsed.reduce((total,table)=>total+table.skipped,0);
   status.textContent=pending.length?`${pending.length} new matches · ${rows.length-pending.length} duplicates · ${skipped} invalid rows. Review player names and scores before adding.`:'No new matches found. Check the column names and use a text-based OGX report PDF.';
   showPending();
  }catch{
   if(request===selection)status.textContent='Could not read this file. Check that it opens correctly and that you are online.';
  }
 });
 function showPending(){
  preview.innerHTML=pending.length?`<table><thead><tr><th>Court</th><th>Team A</th><th>Score</th><th>Team B</th></tr></thead><tbody>${pending.map(m=>`<tr><td>${esc(m.court)}</td><td>${esc(m.teams[0].join(' / '))}</td><td>${m.resultOnly?`Team ${m.winner?'B':'A'} win`:m.scores.join('–')}</td><td>${esc(m.teams[1].join(' / '))}</td></tr>`).join('')}</tbody></table>`:'';
   commit.disabled=!pending.length;
 }
 dialog.addEventListener('close',()=>{selection++;resetImage();});
 imageForm.addEventListener('submit',event=>{
  event.preventDefault();
  const fields=imageForm.elements;
  const {matches}=parseTable([
   ['Court','Team A','Team B','Final score','Date'],
   [fields.court.value,fields.teamA.value,fields.teamB.value,fields.score.value,fields.date.value]
  ]);
  if(!matches.length){status.textContent='Check the teams and enter a final score such as 15–9.';return;}
  const combined=newMatches([...pending,...matches]);
  if(combined.length===pending.length){status.textContent='This result is already in the preview or Match History.';return;}
  pending=combined;
  fields.teamA.value='';fields.teamB.value='';fields.score.value='';
  status.textContent=`${pending.length} matches ready. Add another result or select Add matches to save.`;
  showPending();
 });
 function mergeMatches(matches){
  const roster=new Map(state.players.map(p=>[normalized(p.name),p]));
  const added=newMatches(matches).map(match=>{
   const teamIds=match.teams.map((team,index)=>team.map(name=>{
    let p=roster.get(normalized(name));
    if(!p){
     p={id:uid(),name,gender:'',attendance:'pending',status:'waiting',queuedAt:now(),targetCourt:null,topStreak:0,games:0,wins:0,losses:0,pointsFor:0,pointsAgainst:0,playedMs:0};
     state.players.push(p);
     roster.set(normalized(name),p);
    }
    p.games++;
    p.wins+=Number(index===match.winner);
    p.losses+=Number(index!==match.winner);
    p.pointsFor+=match.scores[index];
    p.pointsAgainst+=match.scores[1-index];
    return p.id;
   }));
   return {...match,teamIds,id:uid(),note:'Imported past match'};
  });
  state.history.push(...added);
  state.history.sort((a,b)=>(b.endedAt??0)-(a.endedAt??0));
  return added.length;
 }
 commit.addEventListener('click',()=>{
  if(!pending.length)return;
  const count=mergeMatches(pending);
  pending=[];preview.innerHTML='';commit.disabled=true;
  status.textContent=`${count} matches added to Match History and the leaderboard.`;
  save();render();
 });
 $('resultsGraphBtn').addEventListener('click',()=>{
  const players=rankedPlayers();
  if(!players.length){alert('Add players before exporting the results graph.');return;}
  const max=players.reduce((n,p)=>Math.max(n,p.wins+p.losses),1);
  const height=140+players.length*32;
  const rows=players.map((p,i)=>{
   const y=125+i*32,win=p.wins/max*400,loss=p.losses/max*400;
   return `<text x="24" y="${y}">${i+1}. ${esc(p.name)}</text><rect x="375" y="${y-14}" width="${win}" height="18" fill="#6331fb"/><rect x="${375+win}" y="${y-14}" width="${loss}" height="18" fill="#22866a"/><text x="800" y="${y}">${p.wins} W / ${p.losses} L</text>`;
  }).join('');
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="920" height="${height}" viewBox="0 0 920 ${height}"><rect width="920" height="${height}" fill="#fff"/><g font-family="system-ui,sans-serif" font-size="14" fill="#241543"><text x="24" y="34" font-size="24" font-weight="bold">OGX Smart Ladder · Results</text><text x="24" y="65">${esc(new Date().toLocaleDateString())} · Wins and losses by player</text><text x="375" y="94" fill="#6331fb">■ Wins</text><text x="460" y="94" fill="#22866a">■ Losses</text>${rows}</g></svg>`;
  const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
  const link=document.createElement('a');
  link.href=url;link.download='ogx-results-graph.svg';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
})();
