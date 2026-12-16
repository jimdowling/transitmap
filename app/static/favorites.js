'use strict';

function setupFavorites(){
    const key='transitmap.favorites.v1:'+location.pathname;
    const dialog=$('favoriteDialog'),picker=$('favoritePicker'),editor=$('favoriteEditor');
    const list=$('favoriteList'),name=$('favoriteName'),warning=$('favoriteWarning');
    const pins=L.layerGroup().addTo(map);
    const migrate=$('importFavorites');
    let places=[],draft,original,boarding,revision=null,saving=false,sequence=0;
    let legacy=[];
    try{
        const saved=JSON.parse(localStorage.getItem(key)||'[]');
        legacy=saved.filter(p=>p && typeof p.name==='string' && p.name.trim() &&
            Number.isFinite(p.lat) && Math.abs(p.lat)<=90 &&
            Number.isFinite(p.lon) && Math.abs(p.lon)<=180 &&
            typeof p.stop==='string' && Number.isFinite(p.meters));
    }catch{}
    migrate.hidden=!legacy.length;
    const point=p=>L.latLng(p.lat,p.lon);
    const description=p=>p.stop+' · '+p.meters+' m';
    function choose(place,destination=false){
        if(replaying)return;
        dialog.close();
        expand(true);
        if(destination){
            ask(place.stop);
        }else{
            locationAt(point(place),place.name,false,place.stop);
        }
    }
    function render(){
        pins.clearLayers();
        list.replaceChildren();
        for(const place of places){
            const star=node('span','★');
            const pin=L.marker(point(place),{
                title:place.name+' · '+description(place),zIndexOffset:2000,
                icon:L.divIcon({html:star,className:'favorite-pin',iconSize:[40,44],iconAnchor:[20,43]})
            }).on('click',()=>choose(place)).addTo(pins);
            pin.getElement().setAttribute('aria-label',place.name+' · '+t('Från ','From ')+place.stop);
            const row=node('div','','favorite-row');
            const from=node('button','');
            from.append(node('b',place.name),node('small',description(place)));
            from.title=t('Från ','From ')+place.stop;
            from.onclick=()=>choose(place);
            const to=node('button',t('Till','To'));
            to.setAttribute('aria-label',t('Till ','To ')+place.name);
            to.onclick=()=>choose(place,true);
            const edit=node('button','✎');
            edit.setAttribute('aria-label',t('Redigera ','Edit ')+place.name);
            edit.onclick=()=>openEditor(point(place),place);
            row.append(from,to,edit);
            list.append(row);
        }
        $('favorites').classList.toggle('has-places',places.length>0);
    }
    function apply(state){
        revision=state.revision;
        places=state.places;
        warning.textContent='';
        render();
    }
    async function load(){
        if(saving || (dialog.open && !editor.hidden))return;
        const id=++sequence;
        try{
            const state=await request('favorites');
            if(id===sequence && (!dialog.open || editor.hidden))apply(state);
        }catch{
            if(id===sequence)warning.textContent=t('Kunde inte hämta favoriter.','Could not load favorites.');
        }
    }
    async function save(next){
        if(saving || revision===null)return false;
        saving=true;
        sequence++;
        try{
            apply(await request('favorites',{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({revision,places:next})}));
            dialog.close();
            return true;
        }catch{
            warning.textContent=t('Kunde inte spara. Öppna Favoriter igen och försök på nytt.',
                'Could not save. Reopen Favorites and try again.');
            return false;
        }finally{
            saving=false;
        }
    }
    function showPicker(){
        editor.hidden=true;
        picker.hidden=false;
        if(!dialog.open)dialog.showModal();
        return load();
    }
    async function openEditor(position,place,station=''){
        if(saving)return;
        if(revision===null){
            await showPicker();
            if(revision===null || !dialog.open)return;
        }
        original=place||places.find(p=>point(p).distanceTo(position)<5);
        const entry=original?{...original}:{lat:position.lat,lon:position.lng,stop:station,meters:0};
        draft=entry;
        warning.textContent='';
        picker.hidden=true;
        editor.hidden=false;
        $('removeFavorite').hidden=!original;
        $('saveFavorite').disabled=!entry.stop;
        name.value=entry.name||station;
        name.setCustomValidity('');
        const info=$('favoriteStop');
        info.textContent=entry.stop?description(entry):t('Söker närmaste hållplats…','Finding nearest stop…');
        if(!dialog.open)dialog.showModal();
        name.focus();
        name.select();
        if(entry.stop)return;
        try{
            boarding??=request('boarding-stops').catch(error=>{boarding=null;throw error;});
            const stops=await boarding;
            if(draft!==entry)return;
            let nearest=Infinity;
            for(const [stop,lat,lon] of stops){
                const meters=position.distanceTo([lat,lon]);
                if(meters<nearest){
                    nearest=meters;
                    entry.stop=stop;
                }
            }
            if(!entry.stop)throw new Error(t('Ingen hållplats hittades.','No stop found.'));
            entry.meters=Math.round(nearest);
            info.textContent=description(entry);
            $('saveFavorite').disabled=false;
        }catch(error){
            if(draft===entry)info.textContent=error.message;
        }
    }
    $('favorites').onclick=showPicker;
    migrate.onclick=async()=>{
        if(revision===null || saving)return;
        const merged=[...places];
        for(const pin of legacy){
            if(!merged.some(p=>point(p).distanceTo(point(pin))<5))merged.push(pin);
        }
        if(await save(merged)){
            migrate.hidden=true;
            try{localStorage.removeItem(key);}catch{}
        }
    };
    $('closeFavorites').onclick=()=>dialog.close();
    $('cancelFavorite').onclick=showPicker;
    $('addFavorite').onclick=()=>openEditor(origin);
    $('removeFavorite').onclick=()=>{
        if(original && confirm(t('Ta bort ','Delete ')+original.name+'?'))save(places.filter(p=>p!==original));
    };
    name.oninput=()=>name.setCustomValidity('');
    editor.onsubmit=e=>{
        e.preventDefault();
        if(!draft.stop)return;
        draft.name=name.value.trim();
        if(!draft.name){
            name.setCustomValidity(t('Ange ett namn.','Enter a name.'));
            name.reportValidity();
            return;
        }
        save([draft,...places.filter(p=>p!==original)]);
    };
    map.on('saveFavorite',({station})=>openEditor(point(station),null,station.stop_name));
    map.on('contextmenu',e=>{
        if(!replaying && !e.propagatedFrom)openEditor(e.latlng);
    });
    window.addEventListener('focus',load);
    load();
}

setupFavorites();
