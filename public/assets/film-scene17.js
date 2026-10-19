// Le film validé est local. Les noms sont composés dans le plan réel du panneau.
// Le train est immobile des images 89 à 103 et démarre à l'image 104 : l'attente au quai
// se fait sur l'image 103 pour que « Calculer » lance le départ sans recherche dans la vidéo.
const REPOS=89/24,QUAI=103/24,DEPART=QUAI,FIN=215/24;
// Zoom léger vers la pancarte : le train, la tour et la caténaire restent entiers.
const ZOOM=1.35,ZOOM_ORIGINE='46.3% 31%';
const sameFrame=(a,b)=>Math.round(a*24)===Math.round(b*24);
export function panelMatrix(points,width,height){
 const [p0,p1,p2,p3]=points.map(([x,y])=>({x:x*width,y:y*height}));
 const dx1=p1.x-p2.x,dx2=p3.x-p2.x,dx3=p0.x-p1.x+p2.x-p3.x,dy1=p1.y-p2.y,dy2=p3.y-p2.y,dy3=p0.y-p1.y+p2.y-p3.y,det=dx1*dy2-dx2*dy1;
 const g=Math.abs(det)>1e-8?(dx3*dy2-dx2*dy3)/det:0,h=Math.abs(det)>1e-8?(dx1*dy3-dx3*dy1)/det:0;
 return [(p1.x-p0.x+g*p1.x)/240,(p1.y-p0.y+g*p1.y)/240,0,g/240,(p3.x-p0.x+h*p3.x)/60,(p3.y-p0.y+h*p3.y)/60,0,h/60,0,0,1,0,p0.x,p0.y,0,1];
}
export async function createFilmScene(host,{station='',onError=()=>{},onLoading=()=>{},onJourneyProgress=()=>{}}={}){
 const wrap=document.createElement('div');wrap.className='film-stage';wrap.setAttribute('aria-hidden','true');
 const v=document.createElement('video');v.muted=true;v.defaultMuted=true;v.playsInline=true;v.preload='auto';v.disablePictureInPicture=true;v.poster='assets/recalage16/quai.webp';
 const sign=document.createElement('canvas');sign.className='film-name';sign.width=960;sign.height=240;sign.style.cssText='position:absolute;left:0;top:0;width:240px;height:60px;transform-origin:0 0;pointer-events:none';sign.hidden=true;
 const zoom=document.createElement('div');zoom.className='film-zoom';zoom.style.cssText=`position:absolute;inset:0;transform:scale(${ZOOM});transform-origin:${ZOOM_ORIGINE}`;
 zoom.append(v,sign);wrap.append(zoom);host.append(wrap);
 let names={from:station,to:station},mode='from',op=0,limit=QUAI,callback=0,raf=0,smooth=0,lastName='',resume=false,destroyed=false,journey=false;
 // Téléchargement abandonné seulement s'il reste bloqué 20 s : un réseau très lent mais qui avance va jusqu'au bout.
 const controller=new AbortController();let deadline=0;const alive=(ms=20000)=>{clearTimeout(deadline);deadline=setTimeout(()=>controller.abort(),ms)};alive();
 let tracking;
 try{const response=await fetch('assets/recalage16/suivi-film.json',{signal:controller.signal});if(!response.ok)throw Error('Suivi indisponible');tracking=await response.json();}
 catch(e){clearTimeout(deadline);wrap.remove();throw e;}
 function paintName(name){if(name===lastName)return;lastName=name;const c=sign.getContext('2d');c.setTransform(4,0,0,4,0,0);c.clearRect(0,0,240,60);let size=27;c.font=`600 ${size}px Geist,system-ui`;let m=c.measureText(name);size*=Math.min(1,212/Math.max(1,m.width,m.actualBoundingBoxLeft+m.actualBoundingBoxRight));c.font=`600 ${size}px Geist,system-ui`;m=c.measureText(name);c.fillStyle='#f5f5ed';c.textAlign='left';c.textBaseline='alphabetic';c.fillText(name,(240+m.actualBoundingBoxLeft-m.actualBoundingBoxRight)/2,(60+m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2);sign.dataset.name=name;}
 function render(time=v.currentTime){const f=tracking.frames[Math.min(215,Math.max(0,Math.round(time*24)))];sign.hidden=!f.corners||f.opacity<=0;if(sign.hidden)return;paintName(names[f.station]);sign.style.opacity=f.opacity;if(!size.w)measure();const W=size.w,H=size.h;sign.style.transform=`matrix3d(${panelMatrix(f.corners,W,H).join(",")})`;}
 function stopFrames(){if(callback&&v.cancelVideoFrameCallback)v.cancelVideoFrameCallback(callback);if(raf)cancelAnimationFrame(raf);if(smooth)cancelAnimationFrame(smooth);callback=raf=smooth=0;}
 // Le compteur suit l'horloge de lecture à chaque rafraîchissement d'écran (60 Hz ou plus),
 // et non plus seulement aux 24 images par seconde du film : rouleaux plus fluides, toujours calés sur le train.
 const journeyAt=time=>Math.max(0,Math.min(1,(time-DEPART)/(FIN-DEPART)));
 function follow(){smooth=0;if(destroyed||!journey||v.paused)return;onJourneyProgress(journeyAt(v.currentTime));smooth=requestAnimationFrame(follow);}
 function tick(_,metadata){callback=raf=0;if(destroyed)return;const time=metadata?.mediaTime??v.currentTime;render(time);if(journey&&!smooth)onJourneyProgress(journeyAt(time));if(time>=limit-1/48){v.pause();if(!sameFrame(v.currentTime,limit))v.currentTime=limit;render(limit);if(journey)onJourneyProgress(1);journey=false;stopFrames();return}if(!v.paused)queueFrame();}
 function queueFrame(){if(callback||raf||destroyed)return;if(v.requestVideoFrameCallback)callback=v.requestVideoFrameCallback(tick);else raf=requestAnimationFrame(tick);}
 // Un événement playing peut suivre un chargement, une reprise ou une mise en tampon.
 v.addEventListener('playing',()=>{queueFrame();if(journey&&!smooth)smooth=requestAnimationFrame(follow);});
 function command(time,end,animate){const ticket=++op;resume=false;v.pause();stopFrames();limit=end;const ready=()=>{if(ticket!==op)return;render(time);if(animate){v.play().then(()=>{if(ticket===op){queueFrame();if(journey&&!smooth)smooth=requestAnimationFrame(follow)}else v.pause()}).catch(e=>{if(ticket===op)refused(e,end)})}};if(sameFrame(v.currentTime,time))ready();else{v.addEventListener('seeked',ready,{once:true});v.currentTime=time;
  // Filet de sécurité : un déplacement resté sans réponse est redemandé (1,5 s puis 3 s), puis la vidéo est rouverte.
  for(const [delay,hard] of [[1500,false],[3000,false],[4500,true]])setTimeout(()=>{if(ticket!==op||!v.seeking)return;if(hard){const t=time;v.load();v.addEventListener('loadedmetadata',()=>{if(ticket===op)v.currentTime=t},{once:true})}else v.currentTime=time+(delay/1e6)},delay);}}
 // Taille mémorisée : la lire pendant un calcul forcerait une mise en page complète au clic.
 const size={w:0,h:0},measure=()=>{size.w=wrap.clientWidth;size.h=wrap.clientHeight};
 const resize=new ResizeObserver(([e])=>{size.w=e.contentRect.width;size.h=e.contentRect.height;render()});resize.observe(wrap);v.addEventListener('seeked',()=>render());
 // Lecture refusée (iPhone en économie d'énergie, lecture automatique bloquée) : image fixe de fin,
 // montant affiché en entier, sans message d'erreur. Lecture coupée par une mise en pause (téléphone verrouillé juste
 // après « Calculer ») : rien à signaler, elle reprend au retour. Les autres échecs restent signalés.
 function refused(e,end){if(e&&e.name==='AbortError')return;const wasJourney=journey;journey=false;stopFrames();if(e&&e.name==='NotAllowedError'){limit=end;if(!sameFrame(v.currentTime,end))v.currentTime=end;render(end);if(wasJourney)onJourneyProgress(1);}else onError('Lecture du film interrompue.');}
 function visibility(){if(document.hidden){resume=!v.paused;v.pause();stopFrames()}else if(resume){resume=false;const ticket=op;v.play().then(()=>{queueFrame();if(journey&&!smooth)smooth=requestAnimationFrame(follow)}).catch(e=>{if(ticket===op)refused(e,limit)})}}
 document.addEventListener('visibilitychange',visibility);
 let blobUrl,blob;
 // Version 720p quand l'écran n'a pas besoin de plus : moitié moins lourde à télécharger et à décoder. Seuil fixé pour
 // tout écran de 1080 points de large (Crosscall : 1080 × 1,35 = 1458, quel que soit le réglage de taille d'affichage).
 // Les écrans plus fins (iPhone Pro Max : 1320 × 1,35 = 1782) gardent la version Full HD. Le suivi du panneau est commun aux deux.
 const besoin=host.clientWidth*(window.devicePixelRatio||1)*ZOOM,source=besoin<=1500?'assets/recalage16/film-720.mp4':'assets/recalage16/film-valide.mp4';
 try{onLoading('Chargement du film…');alive();const file=await fetch(source,{signal:controller.signal});if(!file.ok)throw Error('Film indisponible');
  if(file.body){const reader=file.body.getReader(),chunks=[],total=Number(file.headers.get('content-length'));let received=0,lastPercent=-1;for(;;){const {done,value}=await reader.read();if(done)break;chunks.push(value);received+=value.byteLength;alive();const percent=total?Math.min(100,Math.floor(received/total*100)):-1;if(percent!==lastPercent){lastPercent=percent;onLoading(`Chargement du film · ${percent} %`);}}blob=new Blob(chunks,{type:'video/mp4'});}
  else{alive(120000);blob=await file.blob();}
  clearTimeout(deadline);blobUrl=URL.createObjectURL(blob);onLoading('Ouverture du film…');
  // Safari peut différer loadeddata pour une vidéo masquée. Les métadonnées
  // suffisent pour permettre le seek ; l'affichage déclenche ensuite le décodage.
  // Les 15 s ne comptent que quand l'appli est affichée : Chrome attend qu'un onglet soit visible pour préparer une vidéo.
  await new Promise((resolve,reject)=>{let timer=0;const arm=()=>{clearTimeout(timer);if(!document.hidden)timer=setTimeout(()=>finish(Error('Ouverture vidéo trop longue')),15000)};function finish(error){clearTimeout(timer);document.removeEventListener('visibilitychange',arm);v.removeEventListener('loadedmetadata',ready);v.removeEventListener('error',failed);error?reject(error):resolve();}function ready(){finish()}function failed(){finish(Error('Décodage vidéo indisponible'))}document.addEventListener('visibilitychange',arm);v.addEventListener('loadedmetadata',ready);v.addEventListener('error',failed);arm();v.src=blobUrl;v.load();});}
 catch(e){clearTimeout(deadline);resize.disconnect();document.removeEventListener('visibilitychange',visibility);v.pause();v.removeAttribute('src');v.load();if(blobUrl)URL.revokeObjectURL(blobUrl);wrap.remove();throw e;}
 // Police du nom de gare attendue 3 s au plus ; arrivée plus tard, le panneau est redessiné avec elle.
 await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,3000))]);
 document.fonts.ready.then(()=>{lastName='';render()}).catch(()=>{});
 const api={video:v,sign,wrap,source,blob,isFilm:true,
  setStation(name){names[mode]=name;render()},setNames(from,to){names={from,to};render()},
  arrive({still=false}={}){journey=false;mode='from';command(still?QUAI:0,QUAI,!still)},
  depart({from,to,still=false}){names={from,to};mode='to';journey=!still;onJourneyProgress(still?1:0);
   // Train encore à l'arrêt : on continue la lecture plutôt que de chercher une autre image.
   const t=v.currentTime,start=still?FIN:t>=REPOS&&t<DEPART+1/24?t:DEPART;command(start,FIN,!still)},
  settle({arrival=false}={}){journey=false;mode=arrival?'to':'from';command(arrival?FIN:QUAI,arrival?FIN:QUAI,false)},
  render:()=>render(),resize:()=>render(),setLivery(){},
  inspect(time){command(time,time,false)},
  destroy(){destroyed=true;++op;stopFrames();v.pause();resize.disconnect();document.removeEventListener('visibilitychange',visibility);URL.revokeObjectURL(blobUrl);wrap.remove();}
 };
 api.settle();return api;
}
