'use strict';
(function(){
 const normalized=value=>String(value??'').normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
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
  const roster=importRoster();
  const teamKey=match.teams.map((team,index)=>[team.map(name=>playerKey(roster.get(playerKey(name))?.name||name)).sort(),match.scores[index],match.winner===index]);
  return JSON.stringify([normalized(match.court),Boolean(match.resultOnly),teamKey.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
 }
 function newMatches(matches){
  const seen=new Map();
  const mark=match=>{
   const key=importKey(match),time=match.endedAt??null;
   const times=seen.get(key)??[];
   if(times.some(previous=>previous===null||time===null||Math.floor(previous/1000)===Math.floor(time/1000)))return false;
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
 const genderLabels={female:'Female',male:'Male',f:'Female',m:'Male','non-binary':'Non-binary','prefer not to say':'Prefer not to say'};
 function imagePlayer(value){
  value=String(value).trim();
  const match=/^(.*?)\s*[([](female|male|f|m|non-binary|prefer not to say)[)\]]$/i.exec(value);
  return match?{name:match[1].trim(),gender:genderLabels[normalized(match[2])]}:{name:value,gender:''};
 }
 function historyImageDrafts(lines){
  const matches=[];
  for(let index=1;index<lines.length;index++){
   const metadata=/^(\d{1,2})[/.](\d{1,2})[/.](\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*[·•:–—-]\s*(?:Court\s*)?(\d+)\s*[·•:–—-]\s*Winner\s*:\s*Team\s+([AB])\b/i.exec(lines[index]);
   if(!metadata)continue;
   const result=/^(.+?)\s+(\d{1,3}\s*[-–—]\s*\d{1,3})\s+(.+)$/.exec(lines[index-1]);
   if(!result)continue;
   const [,day,month,year,hour,minute,second,period,court,winner]=metadata;
   const h=period?Number(hour)%12+(period.toUpperCase()==='PM'?12:0):Number(hour);
   const date=`${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`;
   const time=new Date(Number(year),Number(month)-1,Number(day),h,Number(minute),Number(second||0));
   const [,teamA,score,teamB]=result;
   const scores=scorePair(score);
   if(scores[0]===scores[1]||Number(scores[1]>scores[0])!==Number(winner.toUpperCase()==='B')||
      time.getMonth()!==Number(month)-1||time.getDate()!==Number(day)||time.getHours()!==h||time.getMinutes()!==Number(minute)||time.getSeconds()!==Number(second||0))continue;
   matches.push({court,teamA,score,teamB,date,endedAt:time.getTime()});
  }
  return matches;
 }
 const playerKey=name=>normalized(imagePlayer(name).name);
 function importRoster(){
  const roster=new Map(state.players.map(p=>[playerKey(p.name),p]));
  for(const p of state.players)for(const alias of p.importAliases||[]){
   const key=playerKey(alias);
   if(!roster.has(key))roster.set(key,p);
  }
  return roster;
 }
 function imageDrafts(text){
  const lines=text.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
  const rows=historyImageDrafts(lines);
  let court='',date='',block={},activeTeam='';
  const splitColumns=line=>line.split(/\s*[|¦]\s*|\t+| {2,}/);
  const points=value=>/^\d{1,3}$/.test(value);
  const finishBlock=()=>{
   const score=block.score||(points(block.teamAScore)&&points(block.teamBScore)?`${block.teamAScore}–${block.teamBScore}`:'');
   if(block.teamA&&block.teamB&&score)rows.push({court,date,teamA:block.teamA,teamB:block.teamB,score});
   block={};activeTeam='';
  };
  for(const line of lines){
   const courtLabel=/^court\s*[:#]?\s*(\d+)\s*$/i.exec(line);
   const dateLabel=/^(?:date\s*:\s*)?(\d{4}-\d{2}-\d{2})$/i.exec(line);
   if(courtLabel||dateLabel){
    finishBlock();
    if(courtLabel)court=courtLabel[1];
    if(dateLabel)date=dateLabel[1];
    continue;
   }
   const cells=splitColumns(line);
   if(cells.length>=4&&/^(?:court\s+)?\d+$/i.test(cells[0])){
    const scoreIndex=scorePair(cells[2])?2:scorePair(cells[3])?3:-1;
    if(scoreIndex!==-1){
     finishBlock();
     rows.push({court:cells[0].replace(/^court\s+/i,''),teamA:cells[1],score:cells[scoreIndex],teamB:cells[scoreIndex===2?3:2],date:cells.find(cell=>/^\d{4}-\d{2}-\d{2}$/.test(cell))||date});
     continue;
    }
   }
   if(/^team a\s*[|¦]?\s*team b$/i.test(line)){
    finishBlock();activeTeam='both';continue;
   }
   const team=/^team ([ab])(?:\s*[:·]\s*(.*)|\s+(.*))?$/i.exec(line);
   if(team){
    const key=team[1].toLowerCase()==='a'?'teamA':'teamB';
    if(block[key])finishBlock();
    activeTeam=key;
    const value=(team[2]||team[3]||'').trim();
    if(value)block[key]=value;
    continue;
   }
   const score=line.replace(/^(?:final score|score)\s*:\s*/i,'');
   if(scorePair(score)){
    block.score=score;
   }else if(activeTeam==='both'&&cells.length===2){
    if(cells.every(points)){
     [block.teamAScore,block.teamBScore]=cells;
    }else if(cells.every(cell=>/\p{L}/u.test(cell))){
     [block.teamA,block.teamB]=cells;
    }
   }else if(activeTeam==='both'&&/^\d{1,3}\s+\d{1,3}$/.test(line)){
    [block.teamAScore,block.teamBScore]=line.split(/\s+/);
   }else if(activeTeam&&activeTeam!=='both'){
    if(points(line))block[activeTeam+'Score']=line;
    else if(!block[activeTeam]&&/^\p{L}[\p{L}\p{M} .'/()&-]*$/u.test(line)&&!/^(?:live|paused|available|winner|final)$/i.test(line))block[activeTeam]=line;
   }
   if(block.teamA&&block.teamB&&(block.score||(block.teamAScore&&block.teamBScore)))finishBlock();
  }
  finishBlock();
  return rows;
 }
 function parseImageDraft(draft){
  const groups=[names(draft.teamA).map(imagePlayer),names(draft.teamB).map(imagePlayer)];
  const roster=importRoster();
  const teams=groups.map(team=>team.map(p=>roster.get(normalized(p.name))?.name||p.name));
  const {matches}=parseTable([['Court','Team A','Team B','Final score','Date'],[draft.court,teams[0].join(' / '),teams[1].join(' / '),draft.score,draft.date]]);
  if(!matches.length)return null;
  return {...matches[0],endedAt:draft.endedAt??matches[0].endedAt,genders:groups.map(team=>team.map(p=>roster.get(normalized(p.name))?.gender||p.gender)),source:'screenshot'};
 }
 const reviewForm=$('imageReviewForm'),reviewRows=$('imageReviewRows'),manualEntry=$('imageManualEntry');
 function rosterTeamLabel(value){
  return names(value).map(raw=>{
   const detected=imagePlayer(raw);
   const player=importRoster().get(playerKey(detected.name));
   const gender=player?.gender||detected.gender;
   return `${player?.name||detected.name}${gender?` (${gender})`:''}`;
  }).join(' / ');
 }
 const nameReview=$('importNameReview'),nameRows=$('importNameRows');
 function renderImportNames(drafts){
  const roster=importRoster();
  const detected=new Map();
  for(const draft of drafts)for(const value of [draft.teamA,draft.teamB]){
   for(const raw of names(value))detected.set(playerKey(raw),imagePlayer(raw).name);
  }
  $('importRosterNames').innerHTML=state.players.map(p=>`<option value="${esc(p.name)}"></option>`).join('');
  nameRows.innerHTML=[...detected].map(([key,name])=>`<label><span>${esc(name)} · ${roster.has(key)?'On roster':'New or needs review'}</span><input list="importRosterNames" data-detected-name="${esc(key)}" data-initial-name="${esc(roster.get(key)?.name||name)}" value="${esc(roster.get(key)?.name||name)}"></label>`).join('');
  nameReview.open=[...detected.keys()].some(key=>!roster.has(key));
 }
 function applyImportNames(){
  const corrected=new Map([...nameRows.querySelectorAll('[data-detected-name]')].filter(input=>input.value.trim()!==input.dataset.initialName).map(input=>[input.dataset.detectedName,input.value.trim()]));
  for(const input of reviewRows.querySelectorAll('[data-field="teamA"],[data-field="teamB"]')){
   input.value=names(input.value).map(raw=>{
    const original=imagePlayer(raw);
    const newName=corrected.get(playerKey(raw));
    return newName?`${newName}${original.gender?` (${original.gender})`:''}`:raw;
   }).join(' / ');
  }
 }
 $('applyImportNames').addEventListener('click',applyImportNames);
 function showImageDrafts(drafts){
  reviewForm.hidden=!drafts.length;
  renderImportNames(drafts);
  reviewRows.innerHTML=drafts.map((draft,index)=>`<tr data-row-number="${index+1}" data-original-date="${esc(draft.date||'')}" data-ended-at="${draft.endedAt??''}">
   <td><input type="checkbox" data-field="include" aria-label="Include match ${index+1}" checked><span class="review-row-error" data-row-error></span></td>
   ${[['court','Court'],['teamA','Team A'],['score','Final score'],['teamB','Team B'],['date','Date']].map(([field,label])=>`<td><input data-field="${field}" aria-label="${label} for match ${index+1}" type="${field==='date'?'date':'text'}" value="${esc(draft[field]||'')}"></td>`).join('')}
  </tr>`).join('');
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
  manualEntry.open=false;
  showImageDrafts([]);
  imageStatus.textContent='';
  imageText.textContent='';
  imageTextPanel.hidden=true;
 }
 function imageSections(width,height){
  const span=Math.min(1500,Math.max(650,Math.round(width*1.15)));
  const sections=[];
  let top=0;
  while(top<height){
   const length=Math.min(span,height-top);
   sections.push({top,length});
   if(top+length>=height)break;
   top+=Math.floor(span*.72);
  }
  return sections;
 }
 async function readImageSections(reader,file,request){
  await image.decode();
  if(request!==selection||!dialog.open)return null;
  const width=image.naturalWidth,height=image.naturalHeight;
  const sections=imageSections(width,height);
  if(sections.length===1){
   const {data}=await reader.recognize(file,'eng');
   return {texts:[data.text],failed:0};
  }
  const canvas=document.createElement('canvas');
  canvas.width=width;
  const context=canvas.getContext('2d');
  const worker=await reader.createWorker('eng');
  const texts=[];
  let failed=0;
  try{
   for(const [index,{top,length}] of sections.entries()){
    if(request!==selection||!dialog.open)return null;
    imageStatus.textContent=`Reading screenshot section ${index+1} of ${sections.length}…`;
    canvas.height=length;
    context.drawImage(image,0,top,width,length,0,0,width,length);
    try{
     const {data}=await worker.recognize(canvas);
     texts.push(data.text);
    }catch{failed++;}
   }
  }finally{await worker.terminate();}
  return {texts,failed};
 }
 function combineImageDrafts(texts){
  const seen=new Set();
  return texts.flatMap(imageDrafts).filter(draft=>{
   const key=draft.endedAt!=null
    ?JSON.stringify([draft.endedAt,normalized(draft.court)])
    :JSON.stringify([draft.date,normalized(draft.court),normalized(draft.teamA),scorePair(draft.score),normalized(draft.teamB)]);
   if(seen.has(key))return false;
   seen.add(key);
   return true;
  });
 }
 async function readImage(file,request){
  imageUrl=URL.createObjectURL(file);
  image.src=imageUrl;
  imageEditor.hidden=false;
  imageStatus.textContent='Reading text… You can enter results while this runs.';
  try{
   const reader=await loadImageReader();
   const result=await readImageSections(reader,file,request);
   if(!result||request!==selection||!dialog.open)return;
   const text=result.texts.join('\n').trim();
   imageText.textContent=text;
   imageTextPanel.hidden=!imageText.textContent;
   for(const [field,value] of Object.entries(imageSuggestions(text))){
    if(!imageForm.elements[field].value)imageForm.elements[field].value=value;
   }
   const drafts=combineImageDrafts(result.texts).map(draft=>({...draft,teamA:rosterTeamLabel(draft.teamA),teamB:rosterTeamLabel(draft.teamB)}));
   showImageDrafts(drafts);
   if(drafts.length===1){
    for(const [field,value] of Object.entries(drafts[0])){
     const input=imageForm.elements[field];
     if(input&&!input.value)input.value=value;
    }
   }
   imageTextPanel.open=!drafts.length;
   imageStatus.textContent=drafts.length?`${drafts.length} matches auto-filled. Review the detected rows and select Add selected to preview.`:'No complete match rows detected. Check the recognized text or open manual entry.';
   if(result.failed)imageStatus.textContent+=` ${result.failed} screenshot sections could not be read.`;

  }catch(error){
   if(request===selection&&dialog.open)imageStatus.textContent=`Text recognition could not finish. Use a match-history JSON file or enter the result manually. Details: ${error?.message||'Unknown reader error'}`;
  }
 }
 async function readMatchFile(file){
  const payload=JSON.parse(await file.text());
  if(payload.format!=='ogx-match-history-v1'||!Array.isArray(payload.matches))throw Error('Invalid match-history format');
  const matches=payload.matches.map(row=>{
   if(!row||!['court','teamA','teamB','score','date'].every(key=>typeof row[key]==='string'))return null;
   const endedAt=typeof row.timestamp==='string'?Date.parse(row.timestamp):NaN;
   return parseImageDraft({...row,endedAt:Number.isFinite(endedAt)?endedAt:undefined});
  });
  return {matches:matches.filter(Boolean),skipped:matches.filter(match=>!match).length};
 }
 const dialog=$('pastGamesDialog'),fileInput=$('pastGamesFile'),status=$('pastGamesStatus'),preview=$('pastGamesPreview'),commit=$('confirmPastGames');
 let pending=[],selection=0;
 $('pastGamesBtn').addEventListener('click',()=>{
  resetImage();pending=[];selection++;fileInput.value='';status.textContent='';preview.innerHTML='';commit.disabled=true;
  dialog.showModal();
 });
 fileInput.addEventListener('change',async()=>{
  const request=++selection,file=fileInput.files[0];
  resetImage();
  showPending();
  if(!file){status.textContent='Choose a file to preview.';return;}
  if(/^image\/(png|jpeg|webp|bmp|x-ms-bmp)$/i.test(file.type)||/\.(png|jpe?g|webp|bmp)$/i.test(file.name)){
   status.textContent='Add each completed result to the preview, then select Add matches.';
   await readImage(file,request);
   return;
  }
  status.textContent='Reading matches…';
  try{
   let parsed;
   if(/\.json$/i.test(file.name)){
    parsed=[await readMatchFile(file)];
   }else{
    const bytes=new Uint8Array(await file.arrayBuffer());
    const tables=await (/\.pdf$/i.test(file.name)?pdfRows(bytes):excelRows(bytes));
    parsed=tables.map(parseTable);
   }
   if(request!==selection||!dialog.open)return;
   const rows=parsed.flatMap(table=>table.matches);
   const before=pending.length;
   pending=newMatches([...pending,...rows]);
   const added=pending.length-before;
   const skipped=parsed.reduce((total,table)=>total+table.skipped,0);
   status.textContent=rows.length||pending.length?`${added} from this file · ${rows.length-added} duplicates · ${skipped} invalid rows · ${pending.length} ready to save.`:'No new matches found. Check the column names and use a text-based OGX report PDF.';
   showPending();
  }catch{
   if(request===selection)status.textContent=/\.json$/i.test(file.name)?'Choose an OGX match-history JSON file. Full session backups use Import backup.':'Could not read this file. Check that it opens correctly and that you are online.';
  }
 });
 function showPending(){
  preview.innerHTML=pending.length?`<table><caption>${pending.length} matches ready to save</caption><thead><tr><th>Court</th><th>Team A</th><th>Score</th><th>Team B</th></tr></thead><tbody>${pending.map(m=>`<tr><td>${esc(m.court)}</td><td>${esc(m.teams[0].join(' / '))}</td><td>${m.resultOnly?`Team ${m.winner?'B':'A'} win`:m.scores.join('–')}</td><td>${esc(m.teams[1].join(' / '))}</td></tr>`).join('')}</tbody></table>`:'';
   commit.disabled=!pending.length;
 }
 dialog.addEventListener('close',()=>{selection++;resetImage();});
 function imageDraftIssue(draft){
  if(!draft.court.trim())return 'Enter a court.';
  if(!draft.teamA.trim()||!draft.teamB.trim())return 'Enter both teams.';
  const score=scorePair(draft.score);
  if(!score)return 'Use a score such as 15–9.';
  if(score[0]===score[1])return 'Final scores cannot be tied.';
  return 'Use distinct player names and the same number of players on both teams.';
 }
 function stageImageDrafts(drafts){
  if(!drafts.length){status.textContent='Select at least one result.';return [];}
  const results=drafts.map(parseImageDraft);
  const matches=results.filter(Boolean);
  const combined=newMatches([...pending,...matches]);
  const added=combined.length-pending.length;
  const invalid=drafts.length-matches.length;
  pending=combined;
  status.textContent=`${added} added to preview · ${matches.length-added} duplicates skipped · ${pending.length} ready to save.`;
  if(invalid)status.textContent+=` ${invalid} selected ${invalid===1?'row needs':'rows need'} correction.`;
  if(pending.length)status.textContent+=' Select Add matches to save the preview.';
  showPending();
  return results;
 }
 function stageSelectedGames(){
  applyImportNames();
  const before=pending.length;
  const rows=Array.from(reviewRows.rows).filter(row=>row.querySelector('[data-field="include"]').checked);
  const drafts=rows.map(row=>{
   const draft=Object.fromEntries(Array.from(row.querySelectorAll('input[type]:not([type="checkbox"])'),field=>[field.dataset.field,field.value]));
   if(row.dataset.endedAt&&draft.date===row.dataset.originalDate)draft.endedAt=Number(row.dataset.endedAt);
   return draft;
  });
  const results=stageImageDrafts(drafts);
  rows.forEach((row,index)=>{
   if(results[index])row.remove();
   else row.querySelector('[data-row-error]').textContent=`Row ${row.dataset.rowNumber}: ${imageDraftIssue(drafts[index])}`;
  });
  reviewForm.hidden=!reviewRows.rows.length;
  if(pending.length>before)commit.focus();
  else status.focus();
 }
 $('stageSelectedGames').addEventListener('click',stageSelectedGames);
 reviewForm.addEventListener('submit',event=>{
  event.preventDefault();
  stageSelectedGames();
 });
 imageForm.addEventListener('submit',event=>{
  event.preventDefault();
  const fields=imageForm.elements;
  const draft=Object.fromEntries(['court','teamA','teamB','score','date'].map(key=>[key,fields[key].value]));
  if(stageImageDrafts([draft])[0])for(const key of ['teamA','teamB','score'])fields[key].value='';
  else status.textContent+=' '+imageDraftIssue(draft);
 });
 function mergeMatches(matches){
  const roster=importRoster();
  const added=newMatches(matches).filter(match=>new Set(match.teams.flat().map(name=>playerKey(roster.get(playerKey(name))?.name||name))).size===match.teams.flat().length).map(match=>{
   const teamIds=match.teams.map((team,index)=>team.map((raw,position)=>{
    const {name,gender:label}=imagePlayer(raw);
    const gender=match.genders?.[index]?.[position]||label;
    let p=roster.get(playerKey(name));
    if(!p){
     p={id:uid(),name,gender,attendance:'pending',status:'waiting',queuedAt:now(),targetCourt:null,topStreak:0,games:0,wins:0,losses:0,pointsFor:0,pointsAgainst:0,playedMs:0};
     state.players.push(p);
     roster.set(playerKey(name),p);
    }
    if(!p.gender&&gender)p.gender=gender;
    p.games++;
    p.wins+=Number(index===match.winner);
    p.losses+=Number(index!==match.winner);
    p.pointsFor+=match.scores[index];
    p.pointsAgainst+=match.scores[1-index];
    return p.id;
   }));
   return {...match,teams:teamIds.map(team=>team.map(displayName)),teamIds,id:uid(),note:'Imported past match'};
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
 const graphDialog=$('graphExportDialog'),graphLayout=$('graphLayout');
 const graphTitles={court:'Court Report',split:'Head-to-Head',cards:'Player Cards'};
 function graphArtwork(players,layout,offset=0,count=players.length,pageLabel=''){
  const cards=layout==='cards',split=layout==='split';
  const shown=players.slice(offset,offset+count);
  const step=cards?79:53;
  const height=235+shown.length*step;
  const wins=p=>Math.max(0,Number(p.wins)||0);
  const losses=p=>Math.max(0,Number(p.losses)||0);
  const max=players.reduce((n,p)=>Math.max(n,split?Math.max(wins(p),losses(p)):wins(p)+losses(p)),1);
  const total=fmtPlayed(players.reduce((sum,p)=>sum+playedTime(p),0));
  const rect=(x,y,width,height,fill,rx=0)=>`<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="${fill}"/>`;
  const text=(x,y,label,size=16,fill='#201934',weight=500,anchor='start')=>`<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}">${esc(label)}</text>`;
  const accent='#6331FB',mint='#88F9C0',ink='#201934';
  const rows=shown.map((p,index)=>{
   const y=200+index*step,w=wins(p),l=losses(p);
   const name=`${offset+index+1}. ${p.name}`;
   const label=name.length>25?name.slice(0,24)+'…':name;
   const time=fmtPlayed(playedTime(p));
   if(cards)return `<g><title>${esc(name)}</title>${rect(30,y,740,66,'#F4F0FD',10)}${rect(30,y,7,66,accent,3)}
    ${text(52,y+40,label,20,ink,750)}${text(510,y+27,'RECORD',11,'#514263',700,'end')}${text(510,y+49,`${w}–${l}`,22,ink,750,'end')}
    ${text(740,y+27,'TOTAL TIME PLAYED',11,'#514263',700,'end')}${text(740,y+49,time,22,ink,750,'end')}</g>`;
   const unit=(split?151:302)/max,winWidth=w*unit,lossWidth=l*unit;
   const winStart=split?421-winWidth:270,lossStart=split?421:270+winWidth;
   return `<g><title>${esc(name)}</title>${rect(30,y+47,740,1,'#E8E1F2')}${text(38,y+29,label,15,ink,700)}
    ${rect(270,y+10,302,22,'#F1EDF8',3)}${rect(winStart,y+10,winWidth,22,accent)}${rect(lossStart,y+10,lossWidth,22,mint)}
    ${split?rect(420,y+6,2,30,ink):''}${text(636,y+29,`${w}–${l}`,16,ink,700,'end')}${text(755,y+29,time,16,ink,700,'end')}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${height}" viewBox="0 0 800 ${height}" role="img" aria-label="${graphTitles[layout]}">
   ${rect(0,0,800,height,'#fff')}${rect(0,0,800,124,split?'#F4F0FD':'#101017')}${rect(0,120,800,4,accent)}
   <g font-family="system-ui, sans-serif">
    ${text(32,32,'OGX SMART LADDER',15,split?accent:mint,800)}${text(32,84,graphTitles[layout],41,split?ink:'#fff',850)}
    ${text(768,84,new Date().toLocaleDateString(),15,split?ink:'#fff',600,'end')}
    ${text(32,150,`Combined recorded player time · ${total}`,16,ink,700)}
    ${cards?'':`${text(38,186,'PLAYER',12,ink,750)}${rect(270,175,12,12,accent)}${text(288,186,'WINS',12,ink,750)}
    ${rect(431,175,12,12,mint)}${text(451,186,'LOSSES',12,ink,750)}${text(636,186,'W–L',12,ink,750,'end')}${text(755,186,'TOTAL TIME PLAYED',12,ink,750,'end')}`}
    ${rows}${text(32,height-12,'Recorded player time excludes games without duration data.',12,'#514263')}${pageLabel?text(768,height-12,pageLabel,12,'#514263',600,'end'):''}
   </g></svg>`;
 }
 function graphPreview(){
  const players=rankedPlayers();
  $('graphExportPreview').innerHTML=graphArtwork(players,graphLayout.value,0,Math.min(5,players.length),players.length>5?'Preview · first 5 players':'');
 }
 $('resultsGraphBtn').addEventListener('click',()=>{
  if(!rankedPlayers().length){alert('Add players before exporting the results graph.');return;}
  graphPreview();
  graphDialog.showModal();
 });
 graphLayout.addEventListener('change',graphPreview);
 $('graphExportSvg').addEventListener('click',()=>{
  const svg=graphArtwork(rankedPlayers(),graphLayout.value);
  const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
  const link=document.createElement('a');
  link.href=url;link.download=`ogx-results-${graphLayout.value}.svg`;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 $('graphExportPdf').addEventListener('click',()=>{
  const players=rankedPlayers(),layout=graphLayout.value;
  const perPage=layout==='cards'?10:15;
  const pages=Math.ceil(players.length/perPage);
  $('pdfReport').innerHTML=Array.from({length:pages},(_,index)=>
   `<div class="graph-report-page">${graphArtwork(players,layout,index*perPage,perPage,`Page ${index+1} of ${pages}`)}</div>`).join('');
  graphDialog.close();
  document.body.classList.add('printing-session-report');
  window.print();
 });
})();
