'use strict';

function setupFavorites(){
    const key='transitmap.favorites.v1:'+location.pathname;
    const dialog=$('favoriteDialog'),picker=$('favoritePicker'),editor=$('favoriteEditor');
    const list=$('favoriteList'),name=$('favoriteName'),warning=$('favoriteWarning');
    const deletion=$('favoriteDelete');
    const pins=L.layerGroup().addTo(map);
    const migrate=$('importFavorites');
    let places=[],draft,original,revision=null,saving=false,sequence=0;
    // Signed-in project members save on the server; public visitors (403) in this browser.
    let local=false;
    const valid=p=>p && typeof p.name==='string' && p.name.trim() &&
        Number.isFinite(p.lat) && Math.abs(p.lat)<=90 &&
        Number.isFinite(p.lon) && Math.abs(p.lon)<=180 &&
        typeof p.stop==='string' && Number.isFinite(p.meters);
    function readLocal(){
        try{
            const saved=JSON.parse(localStorage.getItem(key)||'[]');
            return Array.isArray(saved)?saved.filter(valid):[];
        }catch{return [];}
    }
    let legacy=readLocal();
    migrate.hidden=!legacy.length;
    function useLocal(){
        local=true;
        migrate.hidden=true;
        const note=dialog.querySelector('small[data-en="Favorites are saved in Transitmap."]');
        if(note)note.textContent=t('Favoriter sparas i den här webbläsaren.','Favorites are saved in this browser.');
    }
    async function store(next){
        if(local){
            localStorage.setItem(key,JSON.stringify(next));
            return {revision:(revision||0)+1,places:next};
        }
        return request('favorites',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({revision,places:next})});
    }
    const point=p=>L.latLng(p.lat,p.lon);
    function choose(place,destination=false){
        if(replaying)return;
        dialog.close();
        expand(true);
        if(destination){
            ask(place.stop);
        }else{
            openFavorite(place);
        }
    }
    function confirmRemoval(place){
        original=place;
        warning.textContent='';
        picker.hidden=editor.hidden=true;
        deletion.hidden=false;
        $('deletePrompt').textContent=t('Ta bort favoriten ','Delete favorite ')+place.name+'?';
        $('cancelDelete').focus();
    }
    function render(){
        pins.clearLayers();
        list.replaceChildren();
        for(const place of places){
            const row=node('div','','favorite-row');
            const from=node('button','');
            const details=favoriteDescription(place);
            from.append(node('b',place.name));
            if(details!==place.name)from.append(node('small',details));
            from.title=place.destination?details:t('Från ','From ')+place.stop;
            from.onclick=()=>choose(place);
            row.append(from);
            if(!place.destination){
                const pin=L.marker(point(place),{
                    title:place.name+' · '+details,zIndexOffset:2000,
                    icon:L.divIcon({html:node('span','★'),className:'favorite-pin',iconSize:[40,44],iconAnchor:[20,43]})
                }).on('click',()=>choose(place)).addTo(pins);
                pin.getElement().setAttribute('aria-label',place.name+' · '+from.title);
                const to=node('button',t('Till','To'),'favorite-to');
                to.setAttribute('aria-label',t('Till ','To ')+place.name);
                to.onclick=()=>choose(place,true);
                row.append(to);
            }
            const link=node('button',t('Länk','Link'),'favorite-link');
            link.title=t('Dela länk eller spara på hemskärmen','Share link or save to home screen');
            link.setAttribute('aria-label',t('Länk till ','Link to ')+place.name);
            link.onclick=()=>openShortcut(place);
            row.append(link);
            const edit=node('button','✎','favorite-edit');
            edit.setAttribute('aria-label',t('Redigera ','Edit ')+place.name);
            edit.onclick=()=>openEditor(point(place),place);
            const remove=node('button',t('Ta bort','Delete'),'favorite-delete');
            remove.setAttribute('aria-label',remove.textContent+' '+place.name);
            remove.onclick=()=>confirmRemoval(place);
            row.append(edit,remove);
            list.append(row);
        }
        $('favorites').classList.toggle('has-places',places.length>0);
    }
    const shortcut=$('shortcutDialog'),shortcutLink=$('shortcutLink');
    function shortcutUrl(place){
        const url=new URL('next',location.origin+location.pathname);
        url.searchParams.set('stop',place.stop);
        if(place.destination)url.searchParams.set('to',place.destination);
        url.searchParams.set('name',place.name);
        if(ui==='en')url.searchParams.set('lang','en');
        return url.href;
    }
    function openShortcut(place){
        const href=shortcutUrl(place);
        $('shortcutTitle').textContent=place.name;
        shortcutLink.textContent=href;
        shortcutLink.href=$('openShortcut').href=href;
        $('shortcutStatus').textContent='';
        $('shortcutCopy').hidden=true;
        $('shareShortcut').hidden=!navigator.share;
        dialog.close();
        shortcut.showModal();
    }
    $('closeShortcut').onclick=()=>shortcut.close();
    $('copyShortcut').onclick=async()=>{
        try{
            await navigator.clipboard.writeText(shortcutLink.href);
            $('shortcutStatus').textContent=t('Länken har kopierats.','Link copied.');
        }catch{
            const field=$('shortcutCopy');
            field.value=shortcutLink.href;
            field.hidden=false;
            field.focus();
            field.select();
            $('shortcutStatus').textContent=t('Kopiera den markerade länken.','Copy the selected link.');
        }
    };
    $('shareShortcut').onclick=async()=>{
        try{
            await navigator.share({title:$('shortcutTitle').textContent,url:shortcutLink.href});
        }catch(error){
            if(error.name!=='AbortError')$('copyShortcut').click();
        }
    };
    function apply(state){
        revision=state.revision;
        places=state.places;
        setFavoriteStops(places);
        warning.textContent='';
        render();
    }
    async function load(){
        if(saving || (dialog.open && picker.hidden))return;
        const id=++sequence;
        const show=state=>{if(id===sequence && (!dialog.open || !picker.hidden))apply(state);};
        if(local)return show({revision:revision||0,places:readLocal()});
        try{
            show(await request('favorites'));
        }catch(error){
            if(error.status===403){
                useLocal();
                return show({revision:0,places:readLocal()});
            }
            if(id===sequence)warning.textContent=t('Kunde inte hämta favoriter.','Could not load favorites.');
        }
    }
    async function save(next,keepOpen=false){
        if(saving || revision===null)return false;
        saving=true;
        sequence++;
        try{
            apply(await store(next));
            if(keepOpen && dialog.open)showPicker(false);
            else dialog.close();
            return true;
        }catch{
            warning.textContent=t('Kunde inte spara. Öppna Favoriter igen och försök på nytt.',
                'Could not save. Reopen Favorites and try again.');
            return false;
        }finally{
            saving=false;
        }
    }
    function showPicker(reload=true){
        editor.hidden=deletion.hidden=true;
        picker.hidden=false;
        const params=new URLSearchParams(location.search);
        const linked=!$('saveJourney').hidden;
        const from=linked?params.get('from'):fromStation.value.trim();
        const to=linked?params.get('to'):$('query').value.trim();
        $('addOrigin').hidden=!from;
        $('addOrigin').querySelector('small').textContent=from;
        $('addJourney').hidden=!from || !to;
        $('addJourney').querySelector('small').textContent=from+' → '+to;
        $('addOrigin').onclick=()=>saveFields(from);
        $('addJourney').onclick=()=>saveFields(from,to);
        if(!dialog.open)dialog.showModal();
        if(reload)return load();
    }
    async function saveFields(from,to){
        if(saving)return;
        warning.textContent=t('Söker hållplatser…','Finding stops…');
        try{
            const [{names},points]=await Promise.all([stations(),boardingLocations()]);
            if(!dialog.open || picker.hidden)return;
            const resolve=text=>names.find(n=>n===text) || names.find(n=>stationKey(n)===stationKey(text));
            const stop=resolve(from),destination=to?resolve(to):null;
            const start=points.find(([name])=>name===stop);
            if(!start || (to && !destination)){
                warning.textContent=t('Välj hållplatser i listan eller sök resan först.',
                    'Select stops from the suggestions or search for the journey first.');
                return;
            }
            const position=L.latLng(start[1],start[2]);
            const saved=places.find(p=>p.stop===stop && (p.destination||null)===destination && p.meters===0);
            openEditor(position,saved,stop,destination);
        }catch{
            warning.textContent=t('Kunde inte hämta hållplatser. Försök igen.','Could not load stops. Try again.');
        }
    }
    async function openEditor(position,place,station='',destination=null){
        if(saving)return;
        if(revision===null){
            await showPicker();
            if(revision===null || !dialog.open)return;
        }
        original=place||places.find(p=>!destination && !p.destination && (!station || station===p.stop) && point(p).distanceTo(position)<5);
        const entry=original?{...original}:{lat:position.lat,lon:position.lng,stop:station,meters:0,destination};
        draft=entry;
        warning.textContent='';
        picker.hidden=deletion.hidden=true;
        editor.hidden=false;
        $('removeFavorite').hidden=!original;
        $('saveFavorite').disabled=!entry.stop;
        name.value=entry.name||(destination?favoriteDescription(entry):station).slice(0,name.maxLength);
        name.setCustomValidity('');
        const info=$('favoriteStop');
        info.textContent=entry.stop?favoriteDescription(entry):t('Söker närmaste hållplats…','Finding nearest stop…');
        if(!dialog.open)dialog.showModal();
        name.focus();
        name.select();
        if(entry.stop)return;
        try{
            const stops=await boardingLocations();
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
            info.textContent=favoriteDescription(entry);
            $('saveFavorite').disabled=false;
        }catch(error){
            if(draft===entry)info.textContent=error.message;
        }
    }
    $('favorites').onclick=()=>showPicker();
    migrate.onclick=async()=>{
        if(revision===null || saving)return;
        const merged=[...places];
        for(const pin of legacy){
            if(!merged.some(p=>!p.destination && point(p).distanceTo(point(pin))<5))merged.push(pin);
        }
        if(await save(merged)){
            migrate.hidden=true;
            try{localStorage.removeItem(key);}catch{}
        }
    };
    $('closeFavorites').onclick=()=>dialog.close();
    $('cancelFavorite').onclick=$('cancelDelete').onclick=()=>showPicker();
    $('addFavorite').onclick=()=>openEditor(origin);
    $('removeFavorite').onclick=()=>confirmRemoval(original);
    $('confirmDelete').onclick=()=>save(places.filter(p=>p!==original),true);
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
