'use strict';
// The card on a tapped vehicle, and the 3D map that follows it. The engine loads only when 3D is opened.
(()=>{
    // The 3D model ends here; the rest of the county is on the 2D map only.
    const model={south:59.1944,north:59.4642,west:17.8044,east:18.3328};
    const stage=$('stage'),note=$('stageNote'),ride=$('ride');
    const inside=v=>v.lat>model.south && v.lat<model.north && v.lon>model.west && v.lon<model.east;
    const find=id=>snapshot?.vehicles.find(v=>v.id===id);
    const paint=v=>(v.mode==='metro'?metroLines.get(String(v.line)):colors[v.mode])||'#5b6f6e';

    function punctuality(v){
        const s=v.delay_seconds;
        if(s==null)return [t('Ingen uppgift om försening','No delay reported'),'unknown'];
        const since=v.delay_reported_at?t(' vid senaste avgång',' at last departure'):'';
        if(Math.abs(s)<60)return [t('I tid','On time')+since,'punctual'];
        const minutes=Math.round(Math.abs(s)/60)+' min';
        return s>0?[minutes+t(' försenad',' late')+since,'late']:[minutes+t(' före tidtabellen',' early')+since,'early'];
    }
    function facts(){
        const box=node('div','','vehicle-facts');
        const head=node('div','','vehicle-head'),badge=node('span','','line-badge'),name=node('strong','');
        const delay=node('div','','vehicle-delay'),position=node('small','');
        head.append(badge,name);
        box.append(head,delay,position);
        return {box,fill(v,extra=''){
            badge.textContent=v.line;
            badge.style.cssText='';
            paintVehicle(badge,v);
            name.textContent=v.destination || vehicle(v);
            const [text,kind]=punctuality(v);
            delay.textContent=text;
            delay.dataset.kind=kind;
            position.textContent=vehicle(v)+' · '+(v.seen?'GPS '+ago(v.seen):t('Beräknad position','Estimated position'))+extra;
        }};
    }

    // The card on the 2D map
    const card=facts(),follow=node('button',t('Följ i 3D','Follow in 3D'),'follow');
    const popup=L.popup({className:'vehicle-card',minWidth:200,maxWidth:260,offset:[0,-8],closeButton:true});
    let shown=null;
    card.box.append(follow);
    popup.setContent(card.box);
    follow.onclick=()=>{
        const v=find(shown);
        if(v)enter(v);
    };
    function fillCard(v){
        card.fill(v);
        const can=inside(v);
        follow.disabled=!can;
        follow.textContent=can?t('Följ i 3D','Follow in 3D'):t('Utanför 3D-kartan','Outside the 3D map');
    }
    map.on('vehicle',({vehicle:v})=>{
        shown=v.id;
        fillCard(v);
        const small=innerWidth<=960 || innerHeight<=520,panel=$('panel').getBoundingClientRect();
        Object.assign(popup.options,{autoPan:true,autoPanPaddingTopLeft:small?[12,130]:[panel.right+16,80],
            autoPanPaddingBottomRight:small?[60,Math.max(12,innerHeight-panel.top+12)]:[80,40]});
        popup.setLatLng([v.lat,v.lon]).openOn(map);
    });
    // The map keeps the card in view while its vehicle moves, until the map is moved by hand.
    map.on('dragstart zoomstart',()=>{popup.options.autoPan=false;});
    map.on('popupclose',e=>{if(e.popup===popup)shown=null;});

    // The 3D map
    let city=null,opening=null,active=false,riding=null,picked=null,stops=[],stopsAt=0,stopsFor=null;
    const panel=facts(),next=node('div','','next-stop'),action=node('button','','follow');
    panel.box.insertBefore(next,panel.box.lastChild);
    ride.append(panel.box,action);

    function say(text){
        note.textContent=text;
        note.hidden=!text;
    }
    // The followed vehicle stays on the map, whatever the header shows.
    const wanted=()=>{
        const service=serviceFilter(lineNumber.value);
        return service?snapshot.vehicles.filter(v=>v.id===riding || v.id===picked || service(v)):snapshot.vehicles;
    };
    const vehicles=()=>wanted().map(v=>({id:v.id,mode:v.mode,line:String(v.line),lat:v.lat,lon:v.lon,
        seen:v.seen||snapshot.timestamp,destination:v.destination,color:paint(v)}));

    async function loadStops(v){
        if(stopsFor===v.id && Date.now()-stopsAt<20000)return;
        const first=stopsFor!==v.id;
        if(first)stops=[];
        stopsFor=v.id;
        stopsAt=Date.now();
        try{
            const rows=await request('trip?'+new URLSearchParams({trip:v.trip,date:v.date,regional:!!v.regional}));
            if(stopsFor!==v.id)return;
            stops=rows;
            if(first && rows.length)city?.aim(v.id,rows[0].lat,rows[0].lon);
        }catch{
            // The delay and the position stand without the stops.
            if(stopsFor===v.id)stops=[];
        }
        show();
    }
    function show(){
        const id=picked ?? riding,v=id && find(id);
        ride.hidden=!v;
        if(!v)return;
        panel.fill(v,city?.where(id)?.underground?t(' · i tunnel',' · in tunnel'):'');
        const now=Date.now()/1000,stop=stopsFor===id && stops.find(r=>(r.expected||r.dep)>=now-20);
        next.textContent=stop?t('Nästa: ','Next: ')+stop.stop_name+' '+clock(stop.expected||stop.dep):'';
        next.hidden=!stop;
        action.textContent=id===riding?t('Sluta följa','Stop following'):t('Följ','Follow');
        action.classList.toggle('stop',id===riding);
    }
    function startRide(v){
        say('');
        picked=null;
        if(city.follow(v.id)){
            riding=v.id;
            loadStops(v);
        }else{
            riding=null;
            say(inside(v)?t('Fordonet syns inte just nu.','The vehicle is not visible right now.'):t('Fordonet är utanför 3D-kartan.','The vehicle is outside the 3D map.'));
        }
        show();
    }
    function stopRide(){
        city?.release();
        riding=picked=null;
        show();
    }
    action.onclick=()=>{
        const id=picked ?? riding,v=find(id);
        if(id===riding)stopRide();
        else if(v)startRide(v);
    };
    $('wholeCity').onclick=()=>{
        stopRide();
        say('');
        city?.overview();
    };

    // The light follows the real sun until the visitor picks day or night.
    const lights=[...$('light').querySelectorAll('button')];
    let light='now';
    function setLight(name){
        light=name;
        for(const b of lights)b.setAttribute('aria-pressed',b.dataset.light===name);
        if(city)city.light=name;
    }
    try{
        const saved=localStorage.getItem('light3d');
        if(lights.some(b=>b.dataset.light===saved))setLight(saved);
    }catch{
        // Without storage each visit starts with the real light.
    }
    for(const b of lights)b.onclick=()=>{
        setLight(b.dataset.light);
        try{
            localStorage.setItem('light3d',light);
        }catch{
            // The choice then holds for this visit only.
        }
    };

    const events={
        software:new URLSearchParams(location.search).has('soft3d'),
        onPick(id){
            picked=id===riding?null:id;
            const v=id && find(id);
            if(v)loadStops(v);
            say('');
            show();
        },
        onEnd(why){
            riding=null;
            if(why==='gone')say(t('Fordonet sänder inte längre sin position.','The vehicle no longer reports its position.'));
            if(why==='outside')say(t('Fordonet har lämnat 3D-kartan.','The vehicle has left the 3D map.'));
            show();
        },
        onLoad(share){
            if(active)say(share<1?t('Laddar 3D-kartan… ','Loading the 3D map… ')+Math.round(share*100)+' %':'');
        },
        onLost(){
            city=null;
            riding=picked=null;
            show();
            say(t('3D-kartan stannade. Gå till 2D-kartan och öppna den igen.','The 3D map stopped. Go to the 2D map and open it again.'));
        }
    };
    function load(){
        if(city)return Promise.resolve(city);
        // A canvas that failed or lost its graphics cannot be used again.
        const old=$('city3d'),canvas=old.cloneNode();
        old.replaceWith(canvas);
        return opening??=import(new URL('static/vendor/city3d/transit.js',document.baseURI).href)
            .then(engine=>engine.open(canvas,events)).then(opened=>{
                city=opened;
                city.light=light;
                return city;
            }).finally(()=>{opening=null;});
    }
    async function enter(v){
        active=true;
        map.closePopup(popup);
        document.body.classList.add('three');
        $('map').inert=true;
        $('flat').focus({preventScroll:true});
        riding=null;
        picked=v.id;
        show();
        try{
            await load();
        }catch(e){
            if(!active)return;
            ride.hidden=true;
            say(['software','webgl'].includes(e.message)?
                t('3D-kartan behöver webbläsarens grafikstöd (WebGL 2), som är avstängt här.','The 3D map needs the browser’s graphics support (WebGL 2), which is off here.'):
                t('3D-kartan kunde inte laddas. Gå till 2D-kartan och försök igen.','The 3D map could not be loaded. Go to the 2D map and try again.'));
            return;
        }
        city.paused=!active;
        if(!active)return;
        city.update(vehicles(),true);
        const current=find(v.id);
        if(current)startRide(current);
        else events.onEnd('gone');
    }
    function leave(){
        active=false;
        const at=(riding && city?.where(riding)) || (city && city.centre());
        if(city){
            city.release();
            city.paused=true;
        }
        riding=picked=null;
        say('');
        show();
        document.body.classList.remove('three');
        $('map').inert=false;
        map.invalidateSize({animate:false});
        if(at)map.setView([at.lat,at.lon],map.getZoom(),{animate:false});
        draw();
        $('history').focus({preventScroll:true});
    }
    $('flat').onclick=leave;
    document.addEventListener('keydown',e=>{
        if(e.key==='Escape' && active && riding)stopRide();
    });

    let none=false;
    function sayNone(){
        const empty=!wanted().some(inside);
        if(empty)say(t('Inga fordon i 3D-kartan passar filtret.','No vehicles in the 3D map match the filter.'));
        else if(none)say('');
        none=empty;
    }
    map.on('filter',()=>{
        if(!active || !city || !snapshot)return;
        city.update(vehicles(),true);
        sayNone();
    });
    map.on('positions',()=>{
        if(!snapshot)return;
        if(shown){
            const v=find(shown);
            if(v){
                fillCard(v);
                popup.setLatLng([v.lat,v.lon]);
            }else map.closePopup(popup);
        }
        if(!active || !city)return;
        city.update(vehicles());
        if(none)sayNone();
        const v=find(picked ?? riding);
        if(v)loadStops(v);
        show();
    });
    setInterval(()=>{
        if(active)show();
        else if(shown && find(shown))card.fill(find(shown));
    },1000);
})();
