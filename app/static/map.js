'use strict';
const $ = id => document.getElementById(id);
const ui = new URLSearchParams(location.search).get('lang')==='en'?'en':'sv';
const t = (swedish,english) => ui==='sv'?swedish:english;
const modes = {
    all:t('Alla','All'),bus:t('Buss','Bus'),metro:t('Tunnelbana','Metro'),
    train:t('Tåg','Train'),tram:t('Spårvagn','Tram'),ferry:t('Båt','Ferry')
};
const vehicle = v => (modes[v.mode] || t('Linje','Line'))+' '+v.line;
const delayLabel = v => v.delay_seconds>0?' · '+delayText(v.delay_seconds)+
    (v.delay_reported_at?t(' vid senaste avgång',' at last departure'):''):'';
const ago = stamp => age(stamp)+t(' s sedan','s ago');
const languageLink=$('language');
const otherLanguage=new URL(location.href);
otherLanguage.searchParams.set('lang',ui==='sv'?'en':'sv');
languageLink.href=otherLanguage.href;
if(ui==='en'){
    document.documentElement.lang='en';
    document.querySelectorAll('[data-en]').forEach(el=>el.textContent=el.dataset.en);
    for(const [key,attr] of [['label','aria-label'],['title','title'],['placeholder','placeholder']]){
        const source='data-en-'+key;
        document.querySelectorAll('['+source+']').forEach(el=>el.setAttribute(attr,el.getAttribute(source)));
    }
    languageLink.lang='sv';
    languageLink.textContent='SV';
    languageLink.setAttribute('aria-label','Byt till svenska');
}
$('lang').value=ui;
$('lang').onchange=()=>{
    const language=$('lang').value;
    if(language!=='auto' && language!==ui)languageLink.click();
};
$('query').oninvalid=e=>e.target.setCustomValidity(t('Skriv en fråga om en avgång.','Enter a departure question.'));
$('query').oninput=()=>{
    $('query').setCustomValidity('');
    clearJourneyLink();
    updateClearButton();
};
const colors = {bus:'#deac14', metro:'#132f30', train:'#703cbc', tram:'#a5500e', ferry:'#008781'};
const blue='#1762bb',red='#c62034',green='#007944';
const metroLines=new Map([
    ['10',blue],['11',blue],['13',red],['14',red],['17',green],['18',green],['19',green]
]);
function paintVehicle(el,{mode,line}){
    const color=mode==='metro'?metroLines.get(String(line)):colors[mode];
    el.style.background=color||'#132f30';
    if(mode==='bus')el.style.color='#252000';
}
const initialZoom=window.innerWidth<680?14:15;
const map = L.map('map',{zoomControl:false,tapHold:false}).setView([59.3429,18.0491],initialZoom);
L.control.zoom({position:'bottomright',zoomInTitle:t('Zooma in','Zoom in'),zoomOutTitle:t('Zooma ut','Zoom out')}).addTo(map);
const baseMap=L.maplibreGL({
    style:'https://tiles.openfreemap.org/styles/liberty',
    attribution:'<a href="https://openfreemap.org/">OpenFreeMap</a> © OpenMapTiles © OpenStreetMap · Trafiklab / SL'
}).addTo(map);
setupBasemap();
function setupBasemap(){
    const button=$('switchMap'),note=$('mapNote');
    const sweden=L.latLngBounds([55,10],[70,25]);
    map.createPane('photos').style.zIndex=250;
    let layer,notice;
    function notify(text){
        clearTimeout(notice);
        note.textContent=text;
        if(text)notice=setTimeout(()=>{note.textContent='';},5000);
    }
    function streets(text=''){
        layer?.remove();
        layer=null;
        button.setAttribute('aria-pressed','false');
        button.querySelector('span').textContent=t('Flygbild','Aerial');
        notify(text);
    }
    function coverage(){
        if(map.getZoom()<13){
            streets(t('Zooma in för att visa flygbilder.','Zoom in to see aerial imagery.'));
            return false;
        }
        if(!sweden.intersects(map.getBounds())){
            streets(t('Flygbilder finns bara i Sverige.','Aerial imagery is available in Sweden only.'));
            return false;
        }
        return true;
    }
    function show(detail){
        if(!coverage())return;
        const preview=t('Förhandsvisning','Preview');
        const credit='<a href="https://geotorget.lantmateriet.se/geodataprodukter/ortofoto-nedladdning-api">© Lantmäteriet</a>';
        layer=L.tileLayer('api/imagery/{z}/{x}/{y}?detail='+detail,{
            pane:'photos',tileSize:512,zoomOffset:-1,noWrap:true,updateWhenIdle:true,
            maxNativeZoom:detail?19:13,maxZoom:22,bounds:sweden,
            attribution:detail?credit:preview+' · '+credit
        });
        if(!detail)notify(t('Flygbild i lägre upplösning från Lantmäteriet.','Lower-resolution preview from Lantmäteriet.'));
        button.setAttribute('aria-pressed','true');
        button.querySelector('span').textContent=t('Karta','Map');
        layer.on('load',e=>{
            if(layer!==e.target || layer.getContainer().querySelector('img.leaflet-tile-loaded'))return;
            streets();
            if(detail)show(false);
            else notify(t('Kunde inte hämta flygbilden.','Could not load aerial imagery.'));
        });
        layer.addTo(map);
    }
    map.on('moveend',()=>{if(layer)coverage();});
    button.onclick=async()=>{
        if(layer)return streets();
        if(!coverage())return;
        button.disabled=true;
        button.setAttribute('aria-busy','true');
        try{
            const {detail}=await request('imagery');
            show(detail);
        }catch{
            streets(t('Kunde inte hämta flygbilden.','Could not load aerial imagery.'));
        }finally{
            button.disabled=false;
            button.removeAttribute('aria-busy');
        }
    };
}
let origin = map.getCenter(), mode = 'all', snapshot, question, recorder, pending=0;
let replaying=false;
const markers = new Map();
const stopLayer=L.layerGroup().addTo(map);
const boardingStops=new Map();
let observed=[], observedAt=0;
const pin=L.marker(origin,{
    icon:L.divIcon({className:'origin-dot',iconSize:[20,20]}),
    interactive:false,keyboard:false,zIndexOffset:5000
}).addTo(map);
const clock = stamp => new Date(stamp*1000).toLocaleTimeString('sv-SE',{timeZone:'Europe/Stockholm',hour:'2-digit',minute:'2-digit'});
const age = stamp => Math.max(0,Math.round(Date.now()/1000-stamp));
function node(tag,text,cls) {
    const n=document.createElement(tag);
    n.textContent=text;
    if(cls) n.className=cls;
    return n;
}
function expand(open){
    $('panel').classList.toggle('collapsed',!open);
    $('toggle').setAttribute('aria-expanded',String(open));
    if(!open && !place?.moved)place=null;
    applyPanel();
}
// Where the user put the panel: the title bar moves it, the grips above and below resize it,
// and a double-click on a grip restores the usual place and size.
const panelMin=120,panelStep=40,panelEdge=8;
let place=null;
const clamp=(value,low,high)=>Math.max(low,Math.min(value,high));
function panelCeiling(){
    return (document.querySelector('header')?.getBoundingClientRect().bottom||0)+panelEdge;
}
function applyPanel(){
    const panel=$('panel'),style=panel.style;
    if(!place){
        for(const key of ['boxSizing','left','right','top','bottom','height','maxHeight'])style[key]='';
        return;
    }
    const ceiling=panelCeiling(),floor=innerHeight-panelEdge;
    const folded=panel.classList.contains('collapsed') && $('toggle').offsetWidth;
    const height=place.height && !folded?Math.min(Math.max(place.height,panelMin),floor-ceiling)+'px':'';
    Object.assign(style,{boxSizing:height && 'border-box',height,maxHeight:height});
    const parent=(panel.offsetParent||document.body).getBoundingClientRect();
    Object.assign(style,{
        left:clamp(place.left,panelEdge,Math.max(panelEdge,innerWidth-panelEdge-panel.offsetWidth))-parent.left+'px',
        top:clamp(place.top,ceiling,Math.max(ceiling,floor-panel.offsetHeight))-parent.top+'px',
        right:'auto',bottom:'auto'
    });
    positionStops();
}
function resetPanel(){
    place=null;
    applyPanel();
}
function movePanel(box,dx,dy){
    place={...place,left:box.left+dx,top:box.top+dy,moved:true};
    applyPanel();
}
function growUp(box,dx,dy){
    const top=clamp(box.top+dy,panelCeiling(),box.bottom-panelMin);
    place={...place,left:box.left,top,height:box.bottom-top};
    applyPanel();
}
function growDown(box,dx,dy){
    const bottom=clamp(box.bottom+dy,box.top+panelMin,innerHeight-panelEdge);
    place={...place,left:box.left,top:box.top,height:bottom-box.top};
    applyPanel();
}
function dragPanel(handle,slack,change,open){
    handle.addEventListener('pointerdown',down=>{
        if(down.button || down.isPrimary===false)return;
        let box;
        const move=e=>{
            if(e.pointerId!==down.pointerId)return;
            const dx=e.clientX-down.clientX,dy=e.clientY-down.clientY;
            if(!box){
                if(Math.hypot(dx,dy)<=slack)return;
                if(open && $('panel').classList.contains('collapsed'))expand(true);
                box=$('panel').getBoundingClientRect();
                handle.setPointerCapture?.(down.pointerId);
                $('panel').classList.add('dragging');
            }
            change(box,dx,dy);
        };
        const end=e=>{
            if(e.pointerId!==down.pointerId)return;
            for(const [type,fn] of [['pointermove',move],['pointerup',end],['pointercancel',end]])window.removeEventListener(type,fn);
            if(!box)return;
            $('panel').classList.remove('dragging');
            // A drag that starts on a button in the title bar must not press it.
            const swallow=event=>{event.stopPropagation();event.preventDefault();};
            handle.addEventListener('click',swallow,true);
            setTimeout(()=>handle.removeEventListener('click',swallow,true),50);
            if(boardingStops.size)fitStops();
        };
        window.addEventListener('pointermove',move);
        window.addEventListener('pointerup',end);
        window.addEventListener('pointercancel',end);
    });
}
dragPanel(document.querySelector('#panel .cap'),5,movePanel);
for(const [id,grow] of [['grip',growUp],['stretch',growDown]]){
    dragPanel($(id),0,grow,true);
    $(id).addEventListener('dblclick',resetPanel);
    // Arrow keys resize; sideways, or with Shift, they move the panel.
    $(id).addEventListener('keydown',e=>{
        const step={ArrowUp:[0,-panelStep],ArrowDown:[0,panelStep],ArrowLeft:[-panelStep,0],ArrowRight:[panelStep,0]}[e.key];
        if(!step)return;
        e.preventDefault();
        if($('panel').classList.contains('collapsed'))expand(true);
        (step[0] || e.shiftKey?movePanel:grow)($('panel').getBoundingClientRect(),...step);
    });
}
window.addEventListener('resize',applyPanel);
if(window.ResizeObserver)new ResizeObserver(()=>{if(place)applyPanel();}).observe($('panel'));
// Live and replay lay the panel out differently: each starts at its usual size.
let panelReplay=document.body.classList.contains('replaying');
new MutationObserver(()=>{
    const now=document.body.classList.contains('replaying');
    if(now!==panelReplay){panelReplay=now;resetPanel();}
}).observe(document.body,{attributeFilter:['class']});
// The part of the map that the panel leaves free.
function openMap(panel,frame,top){
    const {left,right}=frame;
    if(!place){
        const side=right-panel.right>180;
        return {left:side?panel.right:left,right,top,bottom:side?frame.bottom-55:panel.top};
    }
    const floor=frame.bottom-20;
    const size=a=>Math.max(0,a.right-a.left)*Math.max(0,a.bottom-a.top);
    return [
        {left:panel.right,right,top,bottom:floor},
        {left,right:panel.left,top,bottom:floor},
        {left,right,top,bottom:panel.top},
        {left,right,top:Math.max(top,panel.bottom),bottom:floor}
    ].reduce((best,area)=>size(area)>size(best)?area:best);
}
function revealOrigin(){
    if(!$('toggle').offsetWidth || $('panel').classList.contains('collapsed'))return;
    const panel=$('panel').getBoundingClientRect();
    if(place){
        const frame=$('map').getBoundingClientRect();
        const area=openMap(panel,frame,frame.top+90);
        map.panInside(origin,{
            paddingTopLeft:[area.left-frame.left+30,area.top-frame.top],
            paddingBottomRight:[frame.right-area.right+30,frame.bottom-area.bottom+35]
        });
        return;
    }
    const side=innerWidth-panel.right>250;
    map.panInside(origin,{
        paddingTopLeft:[side?panel.right+35:30,90],
        paddingBottomRight:[30,side?35:innerHeight-panel.top+40]
    });
}
$('toggle').onclick=()=>{
    expand($('panel').classList.contains('collapsed'));
    if(boardingStops.size)fitStops();
};
function fitStops(selected){
    if(replaying || !boardingStops.size)return;
    const panel=$('panel').getBoundingClientRect();
    const frame=$('map').getBoundingClientRect();
    const {left,right,top,bottom}=openMap(panel,frame,
        Math.max($('mapTools').getBoundingClientRect().bottom,$('showLine').getBoundingClientRect().bottom));
    const stops=[...boardingStops.values()];
    const points=selected?[selected.getLatLng()]:stops.slice(0,6).map(s=>s.marker.getLatLng());
    points.push(origin);
    const margin=Math.min(104,(right-left)/4);
    const above=Math.min(stops.length>1?60:100,(bottom-top)*0.4);
    map.fitBounds(points,{
        paddingTopLeft:[left-frame.left+margin,top-frame.top+above],
        paddingBottomRight:[frame.right-right+margin,frame.bottom-bottom+20],
        maxZoom:18,animate:false
    });
    const active=stops.find(s=>s.icon.classList.contains('selected'));
    const label=active.icon.querySelector('.stop-label');
    label.classList.remove('before-pin','after-pin');
    const box=label.getBoundingClientRect();
    const overlap=[pin.getElement(),...stops.filter(s=>s!==active).map(s=>s.icon)].some(el=>{
        const r=el.getBoundingClientRect();
        return r.left<box.right && r.right>box.left && r.top<box.bottom && r.bottom>box.top;
    });
    if(overlap || box.top<top+4 || box.left<left || box.right>right){
        const icon=active.icon.getBoundingClientRect();
        label.classList.add(icon.left-left>right-icon.right?'before-pin':'after-pin');
    }
}
map.on('resize',()=>fitStops());
function selectStop(stop){
    for(const entry of boardingStops.values()){
        const active=entry===stop;
        entry.icon.classList.toggle('selected',active);
        entry.marker.setZIndexOffset(active?4000:3000);
        for(const row of entry.rows)row.classList.toggle('at-stop',active);
    }
}
const stopMenu=$('stopMenu');
// A context menu can open before the right button is released.
document.addEventListener('pointerdown',e=>{
    if(!stopMenu.contains(e.target))stopMenu.hidePopover();
},true);
document.addEventListener('keydown',e=>{
    if(e.key==='Escape')stopMenu.hidePopover();
});
function stationMenu(station,x,y){
    $('menuStation').textContent=station.stop_name;
    const action=$('delayHistory');
    action.onclick=()=>{
        stopMenu.hidePopover();
        map.fire('stopHistory',{station});
    };
    $('saveStop').onclick=()=>{
        stopMenu.hidePopover();
        map.fire('saveFavorite',{station});
    };
    if(!stopMenu.matches(':popover-open'))stopMenu.showPopover();
    stopMenu.style.left=Math.max(8,Math.min(x,innerWidth-stopMenu.offsetWidth-8))+'px';
    stopMenu.style.top=Math.max(8,Math.min(y,innerHeight-stopMenu.offsetHeight-8))+'px';
    action.focus({preventScroll:true});
}
// The finger is still down when a long press acts: its release must not click what is there now.
function ignoreRelease(){
    const swallow=e=>{e.preventDefault();e.stopImmediatePropagation();};
    const later=()=>setTimeout(done,400);
    function done(){
        window.removeEventListener('click',swallow,true);
        window.removeEventListener('pointerdown',done,true);
        for(const type of ['pointerup','pointercancel'])window.removeEventListener(type,later,true);
    }
    window.addEventListener('click',swallow,true);
    window.addEventListener('pointerdown',done,true);
    for(const type of ['pointerup','pointercancel'])window.addEventListener(type,later,true);
}
// iPhones send no contextmenu event for a long press, Android does: act once for either.
function onLongPress(el,act,except=''){
    let timer,start=null,held=false;
    const cancel=()=>{clearTimeout(timer);start=null;};
    function fire(e){
        cancel();
        held=true;
        ignoreRelease();
        act(e);
    }
    el.addEventListener('pointerdown',e=>{
        cancel();
        held=false;
        if(e.pointerType!=='touch' || e.isPrimary===false)return;
        if(except && e.target.closest(except))return;
        start=e;
        timer=setTimeout(()=>fire(e),450);
    });
    el.addEventListener('pointermove',e=>{
        if(start && Math.hypot(start.clientX-e.clientX,start.clientY-e.clientY)>10)cancel();
    });
    el.addEventListener('pointerup',cancel);
    el.addEventListener('pointercancel',cancel);
    el.addEventListener('contextmenu',e=>{
        if(!start && !held)return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if(start)fire(start);
    },true);
}
function stopActions(el,station){
    el.setAttribute('aria-haspopup','dialog');
    function open(event){
        if(replaying)return;
        const rect=el.getBoundingClientRect();
        stationMenu(station,event.clientX || rect.left+rect.width/2,event.clientY || rect.bottom);
    }
    el.oncontextmenu=e=>{
        e.preventDefault();
        e.stopPropagation();
        open(e);
    };
    onLongPress(el,()=>{
        if(!replaying)map.fire('stopHistory',{station});
    });
    return open;
}
function boardingStop(r,heading){
    const key=[r.stop_name,r.lat,r.lon].join('|');
    if(boardingStops.has(key))return boardingStops.get(key);
    const index=boardingStops.size;
    const letter=(index>25?String.fromCharCode(64+Math.floor(index/26)):'')+String.fromCharCode(65+index%26);
    const name=r.stop_name+(r.platform?' · '+r.platform:'');
    const icon=node('div','','stop-pin');
    const label=node('span','','stop-label');
    label.append(node('b',heading),node('span',name));
    icon.append(node('span',letter,'stop-letter'),label);
    const title=letter+' · '+heading+' · '+name;
    const marker=L.marker([r.lat,r.lon],{
        title,zIndexOffset:3000,icon:L.divIcon({html:icon,className:'boarding',iconSize:[36,42],iconAnchor:[18,42]})
    }).on('add',e=>{
        const el=e.target.getElement();
        el.setAttribute('aria-label',title);
        stopActions(el,r);
    }).addTo(stopLayer);
    const entry={letter,marker,icon,rows:[]};
    boardingStops.set(key,entry);
    marker.on('click',()=>{
        selectStop(entry);
        expand(true);
        entry.rows[0]?.scrollIntoView({block:'nearest'});
        fitStops(marker);
    });
    if(boardingStops.size===1)selectStop(entry);
    return entry;
}
function focusStop(entry){
    selectStop(entry);
    if($('toggle').offsetWidth)expand(false);
    fitStops(entry.marker);
}
let initialView=true;
map.once('movestart',()=>{initialView=false;});
const fromStation=$('fromStation');
let automatic=false,autoPoint,stationRequest,boardingRequest;
function departurePoint(){
    return {lat:origin.lat,lon:origin.lng,origin:fromStation.value.trim(),automatic};
}
function stations(){
    stationRequest??=request('stations').catch(error=>{
        stationRequest=null;
        throw error;
    });
    return stationRequest;
}
function boardingLocations(){
    boardingRequest??=request('boarding-stops').catch(error=>{
        boardingRequest=null;
        throw error;
    });
    return boardingRequest;
}
const stopList=$('stations');
let editing,highlight=-1,stopIndex,editId=0,favoriteIndex=[];
const choices=[];
function closeStops(){
    if(!editing)return;
    editing.setAttribute('aria-expanded','false');
    editing.removeAttribute('aria-activedescendant');
    editing=null;
    editId++;
    highlight=-1;
    choices.length=0;
    stopList.hidden=true;
    stopList.replaceChildren();
}
function positionStops(){
    if(stopList.hidden)return;
    const box=editing.parentElement.getBoundingClientRect();
    const viewport=window.visualViewport;
    const top=viewport?.offsetTop || 0;
    const above=box.top-top-10;
    const below=top+(viewport?.height || innerHeight)-box.bottom-10;
    const up=below<225 && above>below;
    Object.assign(stopList.style,{
        left:box.left+'px',width:box.width+'px',
        maxHeight:Math.max(44,Math.min(230,up?above:below))+'px'
    });
    stopList.style.top=(up?box.top-stopList.offsetHeight-4:box.bottom+4)+'px';
}
window.addEventListener('resize',positionStops);
window.addEventListener('scroll',positionStops,true);
window.visualViewport?.addEventListener('resize',positionStops);
window.visualViewport?.addEventListener('scroll',positionStops);
if(window.ResizeObserver)new ResizeObserver(positionStops).observe($('panel'));
function stationKey(text){
    return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/-/g,' ');
}
function setFavoriteStops(places){
    favoriteIndex=places.map(place=>({name:place.name,key:stationKey(place.name),place}));
    if(editing)completeStation(editing);
}
function favoriteDescription(place){
    return place.destination?place.stop+' → '+place.destination:place.stop+' · '+place.meters+' m';
}
function openFavorite(place){
    moveOrigin(L.latLng(place.lat,place.lon),place.name);
    setFrom(place.stop,place.meters>0);
    if(place.destination)ask(place.destination);
    else{
        resetDepartures();
        showSuggestions();
    }
}
function chooseStation({name,place},keyboard=false){
    const field=editing;
    closeStops();
    if(place?.destination && field===fromStation){
        openFavorite(place);
        field.blur();
        return;
    }else if(place && field===fromStation){
        locationAt(L.latLng(place.lat,place.lon),place.name,false,place.stop);
    }else{
        field.value=place?(place.destination||place.stop):name;
        field.oninput();
        if(field===fromStation)showSuggestions();
    }
    if(!keyboard)field.blur();
    else if(field===fromStation)$('query').focus();
}
stopList.onmousedown=e=>e.preventDefault();
function appendMatches(entries,term){
    const prefixes=[],others=[];
    const limit=12-choices.length;
    for(const entry of entries){
        const index=entry.key.indexOf(term);
        if(index===0)prefixes.push({entry,index});
        else if(index>0 && others.length<limit)others.push({entry,index});
        if(prefixes.length===limit)break;
    }
    const hits=prefixes.concat(others).slice(0,limit);
    if(!hits.length)return;
    const first=hits[0].entry;
    if(!choices.length && hits.length===1 && !first.place && first.name===editing.value)return;
    for(const {entry,index} of hits){
        const {name,place}=entry;
        const option=node('div',name.slice(0,index));
        const end=index+term.length;
        option.append(node('strong',name.slice(index,end)),name.slice(end));
        if(place){
            option.prepend(node('span','★ ','favorite-star'));
            const details=favoriteDescription(place);
            option.append(node('small',details));
            option.setAttribute('aria-label',t('Favorit','Favorite')+' '+name+', '+details.replace(' · ',', '));
        }
        option.id='station-'+stopList.childElementCount;
        option.setAttribute('role','option');
        option.onclick=()=>chooseStation(entry);
        choices.push(entry);
        stopList.append(option);
    }
    editing.setAttribute('aria-expanded','true');
    stopList.hidden=false;
    positionStops();
}
async function completeStation(field){
    closeStops();
    const term=stationKey(field.value.trim());
    if(!term || document.activeElement!==field)return;
    editing=field;
    stopList.scrollTop=0;
    appendMatches(favoriteIndex,term);
    if(term.length<2 || choices.length===12)return;
    if(!stopIndex){
        const id=editId;
        let data;
        try{data=await stations();}
        catch{return;}
        stopIndex??=data.names.map(name=>({name,key:stationKey(name)}));
        if(id!==editId || stationKey(field.value.trim())!==term)return;
    }
    appendMatches(stopIndex,term);
}
for(const field of [fromStation,$('query')]){
    field.addEventListener('input',()=>completeStation(field));
    field.addEventListener('focus',()=>completeStation(field));
    field.addEventListener('blur',closeStops);
    field.addEventListener('keydown',e=>{
        if(e.isComposing)return;
        if(e.key==='Escape' && !stopList.hidden){
            closeStops();
        }else if(e.key==='ArrowDown' || e.key==='ArrowUp'){
            if(stopList.hidden)completeStation(field);
            const options=stopList.children;
            if(!options.length)return;
            options[highlight]?.removeAttribute('aria-selected');
            if(e.key==='ArrowDown')highlight=(highlight+1)%options.length;
            else highlight=highlight<=0?options.length-1:highlight-1;
            const active=options[highlight];
            active.setAttribute('aria-selected','true');
            field.setAttribute('aria-activedescendant',active.id);
            active.scrollIntoView?.({block:'nearest'});
        }else if(e.key==='Enter' && highlight>=0){
            chooseStation(choices[highlight],true);
        }else if(e.key==='Enter' && field===fromStation){
            $('query').focus();
        }else if(e.key==='Escape' && field===$('query')){
            $('clearQuery').click();
        }else return;
        e.preventDefault();
        e.stopPropagation();
    });
}
function setFrom(value,auto=false){
    fromStation.value=value;
    $('clearFrom').hidden=!value;
    automatic=auto;
    autoPoint=null;
    $('examples').replaceChildren();
    nextSuggestions=0;
}
function updateDepartures(){
    if(question)ask(question.text,'',question.suggestion);
    else suggestLines();
}
const railReach=1000;
function closestStop(point,stops,limit=Infinity){
    let nearest='',distance=limit;
    for(const [name,lat,lon] of stops){
        const meters=point.distanceTo([lat,lon]);
        if(meters<distance){nearest=name;distance=meters;}
    }
    return nearest;
}
async function fillFrom(point){
    const current=()=>autoPoint===point && origin===point;
    let nearest='';
    try{
        nearest=closestStop(point,(await stations()).rail,railReach);
        // No metro or train station within reach: take the closest stop of any kind.
        if(!nearest && current())nearest=closestStop(point,await boardingLocations());
    }catch{return;}
    if(!current())return;
    setFrom(nearest,!!nearest);
    if(!replaying)updateDepartures();
}
fromStation.oninput=()=>{
    setFrom(fromStation.value);
    if(question)resetDepartures($('query').value);
};
fromStation.onchange=()=>showSuggestions();
$('clearFrom').onclick=()=>{
    fromStation.value='';
    fromStation.oninput();
    showSuggestions();
    fromStation.focus({preventScroll:true});
};
function moveOrigin(point,label){
    initialView=false;
    origin=point;
    observed=[];
    pin.setLatLng(point);
    nearby();
    $('place').textContent=label+t(' · Ändra på kartan',' · Tap map to change');
    map.setView(point,Math.max(map.getZoom(),initialZoom),{animate:false});
    revealOrigin();
}
function locationAt(point,label,gps=false,station='') {
    if(replaying)return;
    moveOrigin(point,label);
    setFrom(station || (automatic?'':fromStation.value),!!station);
    if(gps && !fromStation.value.trim()){
        autoPoint=point;
        fillFrom(point);
    }else updateDepartures();
}
// Base-map station symbols are not Leaflet markers: snap a click to the nearest SL stop.
let boardingPoints=null;
async function loadBoardingPoints(){
    if(boardingPoints)return;
    try{
        const points=await boardingLocations();
        boardingPoints=Array.isArray(points)?points:[];
    }catch{ /* Without the stop list, a click is a plain place. */ }
}
// The base map writes a stop's name beside its own symbol, often away from our dot.
function namedStation(latlng){
    const gl=baseMap?.getMaplibreMap?.();
    if($('switchMap').getAttribute('aria-pressed')==='true' || !gl?.getLayer?.('poi_transit'))return null;
    const {x,y}=gl.project([latlng.lng,latlng.lat]);
    const labels=gl.queryRenderedFeatures([[x-6,y-6],[x+6,y+6]],{layers:['poi_transit']});
    let best=null,distance=400;
    for(const {geometry,properties} of labels){
        if(geometry.type!=='Point')continue;
        const spot=L.latLng(geometry.coordinates[1],geometry.coordinates[0]);
        const names=[properties.name,properties['name:latin'],properties.name_en].filter(Boolean).map(n=>n.toLowerCase());
        for(const [name,lat,lon] of boardingPoints||[]){
            const point=L.latLng(lat,lon);
            // Another name counts only next to the symbol, and after any stop of that name.
            const same=names.includes(name.toLowerCase());
            const d=spot.distanceTo(point)+(same?0:300);
            if(d<distance){best={name,point};distance=d;}
        }
    }
    return best;
}
function stationAt(latlng){
    const touch=window.matchMedia?.('(pointer:coarse)')?.matches;
    const click=map.latLngToContainerPoint(latlng);
    let best=null,distance=touch?30:22;
    for(const [name,lat,lon] of boardingPoints||[]){
        const d=click.distanceTo(map.latLngToContainerPoint([lat,lon]));
        if(d<distance){best={name,point:L.latLng(lat,lon)};distance=d;}
    }
    // On a dot, the dot. Otherwise the name under the finger, then the closest dot.
    return best && distance<=12?best:namedStation(latlng) || best;
}
function pickStation(latlng){
    const station=stationAt(latlng);
    if(!station)return false;
    locationAt(station.point,station.name,false,station.name);
    expand(true);
    return true;
}
function pickAt(latlng){
    if(replaying)return;
    if(boardingPoints){
        if(!pickStation(latlng))locationAt(latlng,t('Vid vald plats','Near selected point'));
        return;
    }
    // First click: act at once, then move to a station once the stop list arrives.
    locationAt(latlng,t('Vid vald plats','Near selected point'));
    const point=origin;
    boardingLocations().then(points=>{
        boardingPoints=Array.isArray(points)?points:[];
        if(origin===point && !replaying)pickStation(latlng);
    }).catch(()=>{});
}
// In Historik, a tap or right-click on a stop asks for its delays.
async function pickHistory(latlng,direct=false){
    const action=pending;
    await loadBoardingPoints();
    if(!replaying || pending!==action)return;
    const station=stationAt(latlng);
    if(!station)return;
    const {lat,lng}=station.point;
    map.fire('historyStop',{station:{stop_name:station.name,lat,lon:lng},direct});
}
map.on('click',e=>{
    if(replaying)pickHistory(e.latlng);
    else pickAt(e.latlng);
});
map.on('contextmenu',async e=>{
    e.originalEvent?.preventDefault();
    if(replaying){
        pickHistory(e.latlng,true);
        return;
    }
    await loadBoardingPoints();
    if(replaying)return;
    // Before pickAt, which can move and zoom the map.
    const station=stationAt(e.latlng);
    if(e.held && station){
        const {lat,lng}=station.point;
        map.fire('stopHistory',{station:{stop_name:station.name,lat,lon:lng}});
        return;
    }
    // A long press on a vehicle away from any stop.
    if(e.held && e.originalEvent.target.closest('.leaflet-marker-icon'))return;
    pickAt(e.latlng);
    if(e.propagatedFrom)return;
    if(!station){
        map.fire('savePlace',{latlng:e.latlng});
        return;
    }
    const {lat,lng}=station.point;
    stationMenu({stop_name:station.name,lat,lon:lng},e.originalEvent?.clientX||0,e.originalEvent?.clientY||0);
});
onLongPress(map.getContainer(),e=>map.fire('contextmenu',{
    latlng:map.mouseEventToLatLng(e),originalEvent:e,held:true
}),'.live-stop,.boarding,.leaflet-popup,.leaflet-control');
async function locate(automatic){
    const action=pending;
    const start=origin;
    const current=()=>!replaying && pending===action && origin===start && (!automatic || initialView);
    if(automatic){
        // Only the explicit button may trigger a browser permission prompt.
        if(!navigator.geolocation || !navigator.permissions?.query)return;
        try{
            const permission=await navigator.permissions.query({name:'geolocation'});
            if(permission.state!=='granted' || !current())return;
        }catch{return;}
    }else{
        initialView=false;
        expand(true);
        if(!navigator.geolocation)return message(t('Din position är okänd. Välj en plats på kartan.','Choose a stop on the map. Location is unavailable.'));
        message(t('Hämtar din position…','Finding your location…'));
    }
    navigator.geolocation.getCurrentPosition(p=>{
        if(!current())return;
        if(!automatic)message('');
        locationAt(L.latLng(p.coords.latitude,p.coords.longitude),t('Nära dig','Near you'),true);
    },()=>{
        if(!automatic && current())message(t('Kunde inte hitta din position. Välj startpunkt på kartan.','Location unavailable. Tap the map to choose a starting point.'));
    },{timeout:8000});
}
$('locate').onclick=()=>locate(false);
for(const m of ['all',...Object.keys(colors)]) {
    const button=node('button',modes[m],m===mode?'active':'');
    if(colors[m]) {
        const dot=node('i','');
        dot.style.background=m==='metro'?`linear-gradient(90deg,${blue} 33%,${red} 33% 67%,${green} 67%)`:colors[m];
        button.prepend(dot);
    }
    button.onclick=()=>{
        mode=m;
        document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b===button));
        draw();
    };
    $('modes').append(button);
}
let selectedDelay=null;
for(const band of delayBands){
    const button=node('button',band.label);
    button.style.setProperty('--band',band.color);
    button.title=t('Försening ','Delay ')+band.label+' min';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-pressed','false');
    button.onclick=()=>{
        selectedDelay=selectedDelay===band?null:band;
        for(const other of $('delayKey').querySelectorAll('button')){
            other.setAttribute('aria-pressed',String(other===button && selectedDelay===band));
        }
        draw();
    };
    $('delayKey').append(button);
}
const lineNumber=$('lineNumber');
const showLine=$('showLine');
const modeWords={buss:'bus',bus:'bus',tunnelbana:'metro',tbana:'metro',metro:'metro',tag:'train',train:'train',
    sparvagn:'tram',tram:'tram',bat:'ferry',ferry:'ferry',linje:'',line:''};
const plainWords=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// "4", "Slussen", "buss 4" or "4 mot Radiohuset": the vehicles to keep, or null for all of them.
function serviceFilter(text){
    const words=plainWords(text);
    const kind=Object.hasOwn(modeWords,words[0])?modeWords[words.shift()]:'';
    const line=/^\d+\p{L}*$/u.test(words[0])?words.shift():'';
    const towards=words.filter((word,i)=>!(['mot','till','to','towards'].includes(word) && (line || kind) && !i));
    if(!kind && !line && !towards.length)return null;
    return v=>{
        if(kind && v.mode!==kind || line && String(v.line).trim().toLowerCase()!==line)return false;
        const sign=towards.length?plainWords(v.destination||''):[];
        return towards.every(word=>sign.some(part=>part.startsWith(word)));
    };
}
function filterChanged(){
    draw();
    map.fire('filter');
}
lineNumber.oninput=filterChanged;
// On a phone the field is wider while it has the focus: losing it would move the button from under the finger.
$('clearLine').onmousedown=e=>e.preventDefault();
$('clearLine').onclick=()=>{
    lineNumber.value='';
    filterChanged();
};
lineNumber.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape' && lineNumber.value){
        e.stopPropagation();
        $('clearLine').click();
    }
    if(e.key==='Enter'){
        lineNumber.blur();
        if(!showLine.hidden && !document.body.classList.contains('three'))showLine.click();
    }
};
function fitVehicles(vehicles){
    if($('toggle').offsetWidth)expand(false);
    const panel=$('panel').getBoundingClientRect();
    const beside=innerWidth-panel.right>215;
    const top=showLine.getBoundingClientRect().bottom-$('map').getBoundingClientRect().top;
    map.fitBounds(vehicles.map(v=>[v.lat,v.lon]),{
        paddingTopLeft:[beside?panel.right+25:25,top+22],
        paddingBottomRight:[25,beside?50:innerHeight-panel.top+22],
        maxZoom:15,animate:false
    });
}
function draw(){
    const keep=new Set();
    const service=serviceFilter(lineNumber.value);
    const filtered=!!service || !!selectedDelay;
    const ready=!replaying && snapshot && age(snapshot.timestamp)<60;
    $('clearLine').hidden=!lineNumber.value;
    showLine.hidden=!filtered || !ready;
    if(ready) {
        const occupied=new Set();
        const matches=v=>(mode==='all' || mode===v.mode)
            && (!service || service(v))
            && (!selectedDelay || delayBand(v.delay_seconds)===selectedDelay);
        const stopped=snapshot.live || age(observedAt)>45?[]:observed.filter(matches);
        const vehicles=[...stopped,...snapshot.vehicles.filter(matches)];
        if(filtered){
            showLine.disabled=!vehicles.length;
            const waiting=selectedDelay && ![...observed,...snapshot.vehicles].some(v=>v.delay_seconds!=null);
            const label=vehicles.length?t('Visa på kartan','Show on map'):
                waiting?t('Väntar på förseningsdata…','Waiting for delays…'):t('Inga fordon','No vehicles');
            if(showLine.textContent!==label)showLine.textContent=label;
            showLine.onclick=()=>fitVehicles(vehicles);
        }
        for(const v of vehicles){
            if(!map.getBounds().contains([v.lat,v.lon])) continue;
            const p=map.latLngToContainerPoint([v.lat,v.lon]);
            const grid=Math.floor(p.x/32)+','+Math.floor(p.y/25);
            if(!filtered && !v.at && map.getZoom()<16 && occupied.has(grid))continue;
            if(!v.at && stopped.some(s=>s.line===v.line && s.destination===v.destination && map.distance([s.lat,s.lon],[v.lat,v.lon])<400))continue;
            occupied.add(grid);
            const id=[v.id,v.line,v.trip,v.seen,v.delay_seconds].join('-');
            keep.add(id);
            if(v.at && markers.has(id)){ markers.get(id).remove(); markers.delete(id); }
            if(markers.has(id)) {
                markers.get(id).setLatLng([v.lat,v.lon]);
                continue;
            }
            const el=node('div',v.line,v.at?'marker observed':'marker');
            setVehicleDelay(el,v.delay_seconds);
            const w=Math.max(30,16+String(v.line).length*8);
            paintVehicle(el,v);
            Object.assign(el.style,{width:w+'px',height:'26px'});
            const icon=L.divIcon({html:el,className:'vehicle',iconSize:[w,26]});
            const position=v.at?map.containerPointToLatLng(map.latLngToContainerPoint([v.lat,v.lon]).add([36*stopped.indexOf(v),-16])):[v.lat,v.lon];
            const title=vehicle(v)+' · '+(v.at?t('Vid ','At ')+v.at+' → ':'')+v.destination+delayLabel(v);
            const marker=L.marker(position,{icon,title})
                .on('click',()=>showTrip(v)).addTo(map);
            marker.getElement().setAttribute('aria-label',title);
            markers.set(id,marker);
        }
    }
    markers.forEach((v,id)=>{ if(!keep.has(id)){v.remove();markers.delete(id);} });
}
map.on('moveend',draw);
async function request(path,options){
    const url=new URL('api/'+path,location.href);
    url.searchParams.set('ui',ui);
    let res;
    try{
        const timeout=path.startsWith('voice') || path.startsWith('history/')?120000:30000;
        res=await fetch(url,{signal:AbortSignal.timeout(timeout),...options});
    }catch{
        throw new Error(t('Kunde inte nå tjänsten. Försök igen.','Could not reach the service. Try again.'));
    }
    if(!res.ok){
        const body=await res.json().catch(()=>({}));
        const error=new Error(typeof body.detail==='string'?body.detail:t('Tjänsten är inte tillgänglig. Försök igen.','Service unavailable. Try again.'));
        error.status=res.status;
        throw error;
    }
    const body=await res.json().catch(()=>{throw new Error(t('Kunde inte läsa svaret. Försök igen.','Could not read the response. Try again.'));});
    if(body && body.loading===true)throw new Error(body.detail);
    return body;
}
async function nearby(){
    if(replaying || document.hidden || !snapshot || snapshot.live)return;
    const point=origin;
    try{
        const data=await request('near',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({lat:point.lat,lon:point.lng})});
        if(point!==origin)return;
        observed=data;
        observedAt=data[0]?.seen||Date.now()/1000;
    } catch { observed=[]; }
    draw();
}
const refreshPeriod=5000;
let refreshing=false,refreshTimeout,fillAnimation;
function pauseRefresh(){
    clearTimeout(refreshTimeout);
    fillAnimation?.cancel();
}
function countdown(deadline,failed){
    if(replaying || document.hidden)return;
    const timer=$('refreshTimer');
    const label=failed?t('Nytt försök om ','Retry in '):t('Nästa om ','Next in ');
    $('refreshLabel').textContent=label;
    const duration=deadline-performance.now();
    if(duration<=0)return refresh();
    const easing=matchMedia('(prefers-reduced-motion: reduce)').matches?'steps(5)':'linear';
    fillAnimation=$('refreshFill').animate(
        [{transform:'scaleX(0)'},{transform:'scaleX(1)'}],{duration,easing}
    );
    function update(){
        const remaining=deadline-performance.now();
        if(remaining<=0)return refresh();
        const seconds=Math.ceil(remaining/1000);
        const value=seconds+' s';
        $('refreshTime').textContent=value;
        timer.setAttribute('aria-valuenow',Math.floor(100*(1-remaining/duration)));
        timer.setAttribute('aria-valuetext',label+value);
        timer.title=label+value;
        if(!failed && snapshot.live)$('status').textContent='GPS · '+ago(snapshot.positions);
        refreshTimeout=setTimeout(update,remaining-(seconds-1)*1000);
    }
    update();
}
async function refresh(){
    pauseRefresh();
    if(replaying || document.hidden || refreshing)return;
    refreshing=true;
    const start=performance.now();
    const timer=$('refreshTimer');
    timer.removeAttribute('aria-valuenow');
    timer.title=t('Uppdaterar positioner…','Refreshing positions…');
    timer.setAttribute('aria-valuetext',timer.title);
    $('refreshLabel').textContent=t('Uppdaterar','Refreshing');
    $('refreshTime').textContent='…';
    let failed=false;
    try{
        snapshot=await request('map');
        if(autoPoint)fillFrom(autoPoint);
        else if(!replaying && !$('examples').hidden && editing!==fromStation)showSuggestions();
        if(!observedAt && !snapshot.live)nearby();
        $('status').classList.toggle('live',snapshot.live);
        $('status').textContent=snapshot.live?'GPS · '+ago(snapshot.positions):t('Beräknade positioner','Estimated positions');
        const delays=snapshot.updates && age(snapshot.updates)<420?t('Uppdaterad för ','Updates ')+ago(snapshot.updates):t('Avgångstider hämtas från SL vid sökning','SL departures on request');
        $('source').textContent=(snapshot.live?'GPS':t('Beräknade positioner · Grön ring visar fordon vid hållplats','Estimates · Green ring = reported at stop'))+' · '+delays+' · '+snapshot.timetable;
    } catch(e) {
        failed=true;
        $('status').classList.remove('live');
        $('status').textContent=e.message;
    } finally {
        refreshing=false;
        const now=performance.now();
        const next=failed || now>=start+refreshPeriod?now+refreshPeriod:start+refreshPeriod;
        countdown(next,failed);
    }
    draw();
    map.fire('positions');
}
function updateClearButton(){
    $('clearQuery').hidden=!$('query').value && !$('message').textContent && !$('results').childElementCount;
}
function message(text){
    $('message').textContent=text;
    updateClearButton();
}
const journeyLink=$('journeyLink'),journeyDialog=$('journeyDialog');
const pageTitle=document.title;
function setJourneyLink(from,to){
    const url=new URL(location.pathname,location.origin);
    if(ui==='en')url.searchParams.set('lang','en');
    if(from && to){
        url.searchParams.set('from',from);
        url.searchParams.set('to',to);
    }
    if(location.href!==url.href)window.history.replaceState(null,'',url);
    url.searchParams.set('lang',otherLanguage.searchParams.get('lang'));
    languageLink.href=url.href;
    $('saveJourney').hidden=!from;
    document.title=from?from+' → '+to+' · Transitmap':pageTitle;
    journeyLink.textContent=from?from+' → '+to:'';
    journeyLink.href=location.href;
}
function clearJourneyLink(){
    if(!$('saveJourney').hidden || new URLSearchParams(location.search).has('from'))setJourneyLink();
}
$('saveJourney').onclick=()=>{
    $('copyStatus').textContent='';
    $('manualCopy').hidden=true;
    $('shareJourney').hidden=!navigator.share;
    journeyDialog.showModal();
};
$('closeJourney').onclick=()=>journeyDialog.close();
$('copyJourney').onclick=async()=>{
    try{
        await navigator.clipboard.writeText(journeyLink.href);
        $('copyStatus').textContent=t('Länken har kopierats.','Link copied.');
    }catch{
        const field=$('manualCopy');
        field.value=journeyLink.href;
        field.hidden=false;
        field.focus();
        field.select();
        $('copyStatus').textContent=t('Kopiera den markerade länken.','Copy the selected link.');
    }
};
$('shareJourney').onclick=async()=>{
    try{
        await navigator.share({title:document.title,url:journeyLink.href});
    }catch(error){
        if(error.name!=='AbortError')$('copyJourney').click();
    }
};
async function openJourney(){
    const search=location.search;
    const params=new URLSearchParams(search);
    const from=params.get('from'),to=params.get('to');
    if(!from || !to)return locate(true);
    const id=pending;
    const current=()=>id===pending && !replaying && !fromStation.value && !$('query').value && location.search===search;
    message(t('Öppnar resan…','Opening journey…'));
    try{
        const [{names},points]=await Promise.all([stations(),boardingLocations()]);
        if(!current())return;
        if(!names.includes(from) || !names.includes(to)){
            clearJourneyLink();
            message(t('En hållplats i länken saknas. Välj en ny resa.','A stop in this link is unavailable. Choose a new journey.'));
            return;
        }
        const start=points.find(([name])=>name===from);
        if(start)moveOrigin(L.latLng(start[1],start[2]),from);
        setFrom(from);
        ask(to);
    }catch(error){
        if(current())message(error.message);
    }
}
function resetDepartures(text=''){
    clearJourneyLink();
    expand(true);
    stopLayer.clearLayers();
    boardingStops.clear();
    question=null;
    $('query').value=text;
    $('query').setCustomValidity('');
    $('results').replaceChildren();
    $('departures').scrollTop=0;
    message('');
    return ++pending;
}
function beginSearch(){
    $('query').blur();
    $('examples').hidden=true;
    return resetDepartures();
}
$('clearQuery').onclick=()=>{
    resetDepartures();
    if(recorder?.state==='recording')recorder.stop();
    showSuggestions();
    $('query').focus({preventScroll:true});
};
function row(item,title,subtitle,select,stop){
    const btn=node('button','','result');
    stopActions(btn,item);
    const badge=node('span',item.line,'route');
    paintVehicle(badge,item);
    const name=node('span',title);
    const foot=node('span',subtitle,'foot');
    if(stop){
        foot.classList.add('boarding-info');
        foot.prepend(node('span',stop.letter,'stop-ref'));
        stop.rows.push(btn);
        btn.classList.toggle('at-stop',stop.icon.classList.contains('selected'));
    }
    name.append(foot);
    const times=node('span',clock(item.expected||item.dep),'times');
    const delay=item.expected-item.dep;
    const label=item.expected==null?t('Enligt tidtabell','Scheduled'):delay===0?t('I tid','On time'):clock(item.dep)+' · '+(delay>0?'+':'−')+(Math.abs(delay)<60?Math.abs(delay)+' s':Math.round(Math.abs(delay)/60)+' min');
    times.append(node('span',label,'foot'+(delay>0?' late':'')));
    btn.append(badge,name,times);
    btn.onclick=select;
    $('results').append(btn);
}
function showConnection(legs){
    const results=$('results');
    const metroNames=new Map([
        [blue,t('Blå linjen','Blue line')],[red,t('Röda linjen','Red line')],[green,t('Gröna linjen','Green line')]
    ]);
    legs.forEach((leg,i)=>{
        const previous=legs[i-1];
        const heading=i?t('Byt här','Change here'):t('Kliv på här','Board here');
        const stop=boardingStop(leg,heading);
        const name=leg.mode==='metro'?metroNames.get(metroLines.get(leg.line)):null;
        const title=(name||modes[leg.mode])+t(' mot ',' towards ')+leg.destination;
        let note=leg.stop_name;
        if(previous){
            const wait=Math.floor((leg.leaves-previous.arrival)/60);
            note=t('Byt vid ','Change at ')+note+' · '+wait+t(' min för byte',' min to change');
        }else if(leg.walk){
            note+=' · '+Math.ceil(leg.walk/60)+t(' min till fots',' min walk');
        }
        row(leg,title,note,()=>focusStop(stop),stop);
        const end=node('div','','leg-end');
        const estimate=leg.predicted?t('Beräknad','Estimated'):t('Tidtabell','Scheduled');
        end.append(node('span','↓ '+leg.target_name),node('span',estimate+' '+clock(leg.arrival)));
        results.append(end);
    });
    const last=legs.at(-1);
    const destination=boardingStop({stop_name:last.target_name,lat:last.end_lat,lon:last.end_lon},t('Kliv av här','Get off here'));
    const show=node('button',t('Visa målet','Show destination'));
    show.onclick=()=>focusStop(destination);
    destination.rows.push(show);
    const refresh=node('button',t('Uppdatera resan','Refresh journey'));
    refresh.onclick=()=>ask(question.text);
    const controls=node('div','','journey-actions');
    controls.append(show,refresh);
    results.append(controls);
    fitStops();
}
async function showTrip(v){
    if(v.at){
        if(await ask(v.line+t(' från ',' from ')+v.at)){
            message(v.line+t(' vid ',' reported at ')+v.at+' → '+v.destination+delayLabel(v));
        }
        return;
    }
    map.fire('vehicle',{vehicle:v});
    const id=beginSearch();
    message(vehicle(v)+' → '+v.destination+delayLabel(v)+' · '+(v.seen?'GPS '+ago(v.seen):t('Beräknad position','Estimated')));
    try{
        const rows=await request('trip?'+new URLSearchParams({trip:v.trip,date:v.date,regional:!!v.regional}));
        if(id!==pending)return;
        if(!rows.length)message(t('Inga fler hållplatser på den här turen.','No more stops for this trip.'));
        rows.forEach(r=>{
            const info=r.pickup?t('Kommande hållplats','Upcoming stop'):t('Endast avstigning','Drop-off only');
            row(r,r.stop_name,info,()=>focusStop(boardingStop(r,info)));
        });
    }catch(e){if(id===pending)message(e.message);}
}
async function ask(text,direction='',suggestion){
    if(recorder?.state==='recording')return;
    const id=beginSearch();
    question={text,suggestion};
    $('query').value=text;
    message(t('Söker avgångar…','Checking departures…'));
    try{
        const res=await request('ask',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({...departurePoint(),text,direction,suggestion})});
        if(id!==pending)return;
        if(res.route && $('query').value===text)setJourneyLink(res.route.from,res.route.to);
        if(res.changes){
            message(res.message);
            showConnection(res.rows);
            return true;
        }
        const {mode,line,destination}=res.intent;
        const service=[modes[mode],line].filter(Boolean).join(' ');
        const city=destination==='@city';
        let summary=res.message;
        if(res.rows.length && service && res.rows[0].target_name){
            summary=service+(city?t(' mot stan',' towards the city centre'):t(' till ',' to ')+destination);
        }
        message(summary);
        const heading=res.choose?t('Hållplats','Stop'):t('Kliv på här','Board here');
        for(const r of res.rows){
            const walk=r.walk?t(' · Ca ',' · ~')+Math.ceil(r.walk/60)+t(' min till fots',' min walk'):'';
            const platform=r.platform?' · '+r.platform:'';
            const title=city?r.target_name:r.destination;
            const sign=city && r.destination && r.destination!==title?t(' · Skylt: ',' · Sign: ')+r.destination:'';
            const stop=boardingStop(r,heading);
            row(r,title,r.stop_name+platform+walk+sign,()=>res.choose?ask(text,r.destination,suggestion):focusStop(stop),stop);
        }
        if(res.rows.length)fitStops();
        else{
            showSuggestions();
            revealOrigin();
        }
        return true;
    }catch(e){
        if(id===pending){
            message(e.message);
            showSuggestions();
        }
    }
}
document.querySelector('form').onsubmit=e=>{e.preventDefault();ask($('query').value);};
let nextSuggestions=0;
function showSuggestions(){
    $('examples').hidden=false;
    if(Date.now()>=nextSuggestions)suggestLines();
}
function stationServices(start,lines){
    const services=node('div','','services');
    services.append(node('small',start+t(' · närmaste 90 min',' · next 90 min')));
    for(const mode of ['metro','train','tram','bus','ferry']){
        const group=lines.filter(line=>line.mode===mode);
        if(!group.length)continue;
        const row=node('div','','service-row');
        row.append(node('span',modes[mode]));
        const buttons=node('div','','service-lines');
        group.sort((a,b)=>a.line.localeCompare(b.line,'sv',{numeric:true}));
        for(const line of group){
            const button=node('button','');
            button.setAttribute('aria-label',vehicle(line));
            const badge=node('span',line.line,'route');
            paintVehicle(badge,line);
            button.append(badge);
            button.onclick=()=>ask(vehicle(line),'',line);
            buttons.append(button);
        }
        row.append(buttons);
        services.append(row);
    }
    return services;
}
async function suggestLines(){
    const point=origin;
    const start=fromStation.value;
    nextSuggestions=Date.now()+60000;
    const examples=$('examples');
    try{
        const lines=await request('suggestions',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify(departurePoint())});
        if(point!==origin || start!==fromStation.value)return;
        if(start.trim()){
            const content=lines.length?stationServices(start,lines):node('small',t(
                'Inga tillgängliga avgångar från '+start+' de närmaste 90 minuterna.',
                'No available departures from '+start+' in the next 90 minutes.'));
            examples.replaceChildren(content);
            return;
        }
        const buttons=lines.map(line=>{
            const button=node('button',vehicle(line));
            button.onclick=()=>ask(button.textContent,'',line);
            return button;
        });
        examples.replaceChildren(...buttons);
        if(!buttons.length)examples.append(node('small',t('Inga förslag i närheten. Välj en annan startplats på kartan.','No suggestions nearby. Choose another starting point on the map.')));
    }catch{
        if(point!==origin || start!==fromStation.value)return;
        nextSuggestions=Date.now()+15000;
        examples.replaceChildren();
    }
}
$('mic').onclick=async()=>{
    if(recorder?.state==='recording'){recorder.stop();return;}
    const id=beginSearch();
    if(!window.isSecureContext || !navigator.mediaDevices){
        return message(t('Mikrofonen kräver en säker HTTPS-anslutning. Öppna appen i webbläsaren.','Microphone access requires a trusted HTTPS connection. Open the app in your browser.'));
    }
    let stream,context,timer,frame;
    const mic=$('mic');
    const release=()=>{
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        stream?.getTracks().forEach(t=>t.stop());
        context?.close();
        $('level').hidden=true;
        mic.classList.remove('recording');
        mic.setAttribute('aria-label',t('Spela in en fråga','Record question'));
        $('toggle').disabled=false;
    };
    mic.disabled=true;
    message(t('Väntar på åtkomst till mikrofonen…','Waiting for microphone access…'));
    try{
        context=new AudioContext();
        await context.resume();
        if(id!==pending){release();mic.disabled=false;return;}
        stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,autoGainControl:true}});
        if(id!==pending){release();mic.disabled=false;return;}
        const analyser=context.createAnalyser();
        context.createMediaStreamSource(stream).connect(analyser);
        const samples=new Float32Array(analyser.fftSize);
        const pause=new SpeechPause();
        const measure=now=>{
            analyser.getFloatTimeDomainData(samples);
            let peak=0,power=0;
            for(const s of samples){
                peak=Math.max(peak,Math.abs(s));
                power+=s*s;
            }
            $('level').value=Math.min(1,Math.sqrt(peak)*2);
            if(pause.finished(Math.sqrt(power/samples.length),now)){
                if(recorder.state==='recording')recorder.stop();
                return;
            }
            frame=requestAnimationFrame(measure);
        };
        const chunks=[];
        recorder=new MediaRecorder(stream);
        recorder.ondataavailable=e=>chunks.push(e.data);
        recorder.onstop=async()=>{
            release();
            if(id!==pending){mic.disabled=false;return;}
            mic.disabled=true;
            message(t('Tolkar din fråga med Whisper…','Transcribing with Whisper…'));
            try{
                const decoder=new OfflineAudioContext(1,1,16000);
                const clip=await decoder.decodeAudioData(await new Blob(chunks).arrayBuffer());
                if(id!==pending)return;
                const pcm=new Int16Array(clip.length);
                for(let c=0;c<clip.numberOfChannels;c++){
                    const channel=clip.getChannelData(c);
                    for(let i=0;i<clip.length;i++) pcm[i]+=Math.max(-1,Math.min(channel[i],1))*32767/clip.numberOfChannels;
                }
                const lang=$('lang').value;
                const {text}=await request('voice?language='+lang,{method:'POST',headers:{'Content-Type':'audio/pcm'},body:pcm});
                if(id===pending)await ask(text);
            }catch(e){if(id===pending)message(e.name==='EncodingError'?t('Kunde inte läsa inspelningen. Försök igen.','Could not read the recording. Please try again.'):e.message);}
            finally{mic.disabled=false;}
        };
        recorder.start();
        timer=setTimeout(()=>{if(recorder.state==='recording')recorder.stop();},15000);
        mic.disabled=false;
        mic.classList.add('recording');
        mic.setAttribute('aria-label',t('Stoppa inspelningen','Stop recording'));
        $('toggle').disabled=true;
        $('level').hidden=false;
        frame=requestAnimationFrame(measure);
        message(t('Lyssnar… Pausa eller tryck på mikrofonen för att avsluta.','Listening… Pause to finish or tap the microphone.'));
    }catch(e){
        release();
        mic.disabled=false;
        if(id!==pending)return;
        message(e.name==='NotAllowedError'?t('Tillåt mikrofonen i webbplatsens inställningar och försök igen.','Allow the microphone in site settings, then try again.'):t('Kontrollera mikrofonen eller skriv din fråga.','Microphone unavailable. Check your input device or type your question.'));
    }
};
function tick(){$('clock').textContent=clock(Date.now()/1000);}
tick();
openJourney();
refresh();
setInterval(tick,10000);
setInterval(nearby,45000);
document.addEventListener('visibilitychange',refresh);
