const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const read=file=>fs.readFileSync(path.join(__dirname,'../app/static',file),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function page(t,lang,handle,configure=()=>{},extra='',url='https://example.test/?lang='+lang){
    const dom=new JSDOM(read('index.html'),{url,runScripts:'outside-only'});
    const w=dom.window;
    t.after(()=>w.close());
    w.eval(read('vendor/leaflet.js'));
    w.L.maplibreGL=()=>({addTo(){return {getMaplibreMap:()=>w.glForTest};}});
    w.fetch=async(url,options)=>{
        if(url.pathname==='/api/imagery')return {ok:true,json:async()=>({detail:true})};
        const data=await handle(url.pathname,options.body?JSON.parse(options.body):null,url.searchParams);
        return {ok:true,json:async()=>data};
    };
    // jsdom has no popovers.
    Object.assign(w.document.getElementById('stopMenu'),{
        matches:()=>false,
        showPopover(){this.dataset.open='';},
        hidePopover(){delete this.dataset.open;}
    });
    configure(w);
    w.eval(read('delays.js')+'\n'+read('map.js')+'\nwindow.mapForTest=map;window.stopActionsForTest=stopActions;window.stationAtForTest=stationAt;\n'+extra);
    return {w,$:id=>w.document.getElementById(id)};
}

function allowLocation(w){
    w.navigator.permissions={query:async()=>({state:'granted'})};
    w.navigator.geolocation={getCurrentPosition(done){
        done({coords:{latitude:59.34,longitude:18.05}});
    }};
}

const stations={
    names:['Carlslund','Odenplan','Slussen','Stockholm City'],
    rail:[['Slussen',59.32,18.07],['Odenplan',59.341,18.05],['Stockholm City',59.33,18.06]]
};

for(const lang of ['sv','en']){
    test(lang+' language menu uses the page language switch and keeps automatic speech local',async t=>{
        const other=lang==='sv'?'en':'sv';
        const {w,$}=page(t,lang,()=>[]);
        await settle();
        let next=null;
        $('language').onclick=event=>{
            event.preventDefault();
            next=new URL(event.currentTarget.href).searchParams.get('lang');
        };
        assert.equal($('lang').value,lang);
        for(const value of ['auto',lang,other]){
            $('lang').value=value;
            $('lang').dispatchEvent(new w.Event('change'));
            assert.equal(next,value===other?other:null);
        }
        const requests=[];
        const translated=page(t,next,(url,body,params)=>{
            requests.push(params.get('ui'));
            return {rows:[],intent:{},message:'OK'};
        });
        const field=translated.$;
        assert.equal(translated.w.document.documentElement.lang,other);
        assert.equal(field('lang').value,other);
        assert.equal(field('history').textContent,other==='en'?'Replay':'Historik');
        assert.equal(field('query').labels[0].textContent,other==='en'?'To':'Till');
        assert.equal(field('byTotals').textContent,other==='en'?'Trends':'Över tid');
        assert.match(field('modes').textContent,other==='en'?/Metro/:/Tunnelbana/);
        field('query').value='Slussen';
        translated.w.document.querySelector('form').requestSubmit();
        await settle();
        assert.ok(requests.length>0 && requests.every(language=>language===other));
    });
}

test('Liberty opens by default and only requests aerial imagery on demand',async t=>{
    let style;
    let imageryRequests=0;
    const {w,$}=page(t,'sv',()=>[],w=>{
        w.L.maplibreGL=options=>({addTo(){style=options.style;}});
        const fetch=w.fetch;
        w.fetch=(url,options)=>{
            if(url.pathname==='/api/imagery')imageryRequests++;
            return fetch(url,options);
        };
    });
    await settle();
    const button=$('switchMap');
    assert.equal(style,'https://tiles.openfreemap.org/styles/liberty');
    assert.equal(imageryRequests,0);
    assert.equal(button.getAttribute('aria-pressed'),'false');
    assert.equal(button.textContent.trim(),'Flygbild');
    button.click();
    await settle();
    assert.equal(imageryRequests,1);
    assert.equal(button.getAttribute('aria-pressed'),'true');
    assert.equal(button.textContent.trim(),'Karta');
    button.click();
    assert.equal(button.getAttribute('aria-pressed'),'false');
    assert.equal(button.textContent.trim(),'Flygbild');
    button.click();
    await settle();
    assert.equal(button.getAttribute('aria-pressed'),'true');
    w.mapForTest.setZoom(12);
    assert.equal(button.getAttribute('aria-pressed'),'false');
});

test('imagery service failure leaves the street map usable',async t=>{
    const { $ }=page(t,'en',()=>[],w=>{
        w.fetch=async()=>{throw new Error('unavailable');};
    });
    $('switchMap').click();
    await settle();
    assert.equal($('switchMap').getAttribute('aria-pressed'),'false');
    assert.equal($('switchMap').disabled,false);
    assert.equal($('switchMap').textContent.trim(),'Aerial');
    assert.equal($('mapNote').textContent,'Could not load aerial imagery.');
});

function favoriteStore(){
    let state={revision:0,places:[]};
    return body=>{
        if(body){
            assert.equal(body.revision,state.revision);
            state={revision:state.revision+1,places:body.places};
        }
        return structuredClone(state);
    };
}

function enableDialog(w){
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    w.HTMLDialogElement.prototype.close=function(){this.open=false;};
    w.confirm=()=>true;
}

test('favorite pins persist, fill From with the nearest boarding stop and can be edited',async t=>{
    const calls=[];
    const store=favoriteStore();
    function favoritesPage(){
        return page(t,'sv',(url,body)=>{
            if(url==='/api/favorites')return store(body);
            if(url==='/api/boarding-stops')return [
                ['Odenplan',59.3429,18.0491],['Slussen',59.32,18.07],['Busstorget',59.3202,18.072]
            ];
            if(url==='/api/suggestions')calls.push(body);
            return [];
        },enableDialog,read('favorites.js'));
    }
    const {w,$}=favoritesPage();
    await settle();
    w.mapForTest.fire('click',{latlng:w.L.latLng(59.3201,18.072)});
    $('favorites').click();
    $('addFavorite').click();
    await settle();
    assert.match($('favoriteStop').textContent,/Busstorget/);
    $('favoriteName').value='Hem';
    $('saveFavorite').click();
    await settle();
    assert.equal($('favoriteDialog').open,false);
    assert.equal(w.localStorage.length,0);
    const saved=favoritesPage();
    await settle();
    const field=saved.$;
    const pin=saved.w.document.querySelector('.favorite-pin');
    assert.match(pin.title,/Hem/);
    pin.click();
    await settle();
    assert.equal(field('fromStation').value,'Busstorget');
    assert.equal(calls.at(-1).automatic,true);
    assert.equal(calls.at(-1).lat,59.3201);
    assert.ok(!JSON.stringify(calls).includes('Hem'));
    field('favorites').click();
    field('favoriteList').querySelector('.favorite-edit').click();
    field('favoriteName').value='Jobbet';
    field('saveFavorite').click();
    await settle();
    assert.match(field('favoriteList').textContent,/Jobbet/);
    field('clearFrom').click();
    field('favorites').click();
    field('favoriteList').querySelector('button').click();
    assert.equal(field('fromStation').value,'Busstorget');
    field('favorites').click();
    field('favoriteList').querySelector('.favorite-edit').click();
    field('removeFavorite').click();
    field('confirmDelete').click();
    await settle();
    assert.equal(saved.w.document.querySelector('.favorite-pin'),null);
    assert.deepEqual(store(),{revision:3,places:[]});
});

test('save From alone or with To, reopen journeys and remove just one favorite',async t=>{
    const store=favoriteStore(),requests=[];
    function open(){
        return page(t,'sv',(url,body)=>{
            if(url==='/api/favorites')return store(body);
            if(url==='/api/stations')return stations;
            if(url==='/api/boarding-stops')return stations.rail;
            if(url==='/api/ask'){
                requests.push(body);
                return {rows:[],message:'OK',intent:{},route:{from:body.origin,to:body.text}};
            }
            return [];
        },enableDialog,read('favorites.js'));
    }
    const {$}=open();
    await settle();
    $('fromStation').value='Odenplan';
    $('favorites').click();
    assert.ok($('addJourney').hidden);
    $('addOrigin').click();
    await settle();
    assert.equal($('favoriteName').value,'Odenplan');
    $('favoriteName').value='Hem';
    $('saveFavorite').click();
    await settle();
    for(const to of ['Slussen','Stockholm City']){
        $('query').value=to;
        $('favorites').click();
        assert.ok(!$('addJourney').hidden);
        assert.ok(!$('addOrigin').hidden);
        $('addJourney').click();
        await settle();
        assert.equal($('favoriteName').value,'Odenplan → '+to);
        $('saveFavorite').click();
        await settle();
    }
    assert.equal(store().places.length,3);
    const {w,$:field}=open();
    await settle();
    assert.equal(w.document.querySelectorAll('.favorite-pin').length,1);
    field('favorites').click();
    await settle();
    const rows=()=>field('favoriteList').querySelectorAll('.favorite-row');
    rows()[1].firstChild.click();
    await settle();
    assert.equal(field('fromStation').value,'Odenplan');
    assert.equal(field('query').value,'Slussen');
    assert.deepEqual(requests,[{origin:'Odenplan',text:'Slussen',automatic:false,lat:59.341,lon:18.05,direction:''}]);
    field('favorites').click();
    rows()[2].firstChild.click();
    await settle();
    assert.equal(field('fromStation').value,'Odenplan');
    assert.equal(field('query').value,'');
    assert.equal(requests.length,1);
    assert.ok(field('saveJourney').hidden);
    field('favorites').click();
    rows()[1].querySelector('.favorite-delete').click();
    field('cancelDelete').click();
    await settle();
    assert.equal(store().places.length,3);
    rows()[1].querySelector('.favorite-delete').click();
    assert.match(field('deletePrompt').textContent,/Slussen/);
    field('confirmDelete').click();
    await settle();
    assert.equal(rows().length,2);
    assert.deepEqual(store().places.map(p=>p.name),['Odenplan → Stockholm City','Hem']);
    field('closeFavorites').click();
    field('query').focus();
    field('query').value='oden';
    field('query').dispatchEvent(new w.Event('input'));
    await settle();
    assert.doesNotMatch(field('stations').textContent,/Slussen/);
    field('stations').firstChild.click();
    assert.equal(field('query').value,'Stockholm City');
});

test('browser favorites are imported only on request and preserved if saving fails',async t=>{
    const key='transitmap.favorites.v1:/';
    const pin={name:'Hem',stop:'Slussen',lat:59.32,lon:18.07,meters:0};
    const store=favoriteStore();
    let offline=true;
    const {w,$}=page(t,'sv',(url,body)=>{
        if(url!=='/api/favorites')return [];
        if(body && offline)throw new Error('offline');
        return store(body);
    },w=>{
        enableDialog(w);
        w.localStorage.setItem(key,JSON.stringify([pin,pin]));
    },read('favorites.js'));
    $('favorites').click();
    await settle();
    assert.equal(store().revision,0);
    assert.equal($('importFavorites').hidden,false);
    $('importFavorites').click();
    await settle();
    assert.match($('favoriteWarning').textContent,/Kunde inte spara/);
    assert.ok(w.localStorage.getItem(key));
    offline=false;
    $('importFavorites').click();
    await settle();
    assert.deepEqual(store().places,[pin]);
    assert.equal(w.localStorage.getItem(key),null);
    assert.equal($('importFavorites').hidden,true);
});

test('a favorite saved from a stop sends its stop name as the destination',async t=>{
    const calls=[];
    const store=favoriteStore();
    const {w,$}=page(t,'en',(url,body)=>{
        if(url==='/api/favorites')return store(body);
        if(url==='/api/ask')calls.push(body);
        return {intent:{},message:'OK',rows:[]};
    },enableDialog,read('favorites.js'));
    await settle();
    w.mapForTest.fire('saveFavorite',{station:{stop_name:'Slussen',lat:59.32,lon:18.07}});
    assert.equal($('favoriteName').value,'Slussen');
    $('favoriteName').value='Work';
    $('saveFavorite').click();
    await settle();
    $('favorites').click();
    $('favoriteList').querySelector('[aria-label="To Work"]').click();
    await settle();
    assert.equal(calls[0].text,'Slussen');
    assert.ok(!JSON.stringify(calls).includes('Work'));
});

test('each favorite offers a next-departures link for the home screen',async t=>{
    const places=[
        {name:'Work',lat:59.32,lon:18.07,stop:'Slussen',destination:null,meters:0},
        {name:'Hem & bort',lat:59.3429,lon:18.0491,stop:'Odenplan',destination:'T-Centralen',meters:0}
    ];
    const {w,$}=page(t,'en',url=>url==='/api/favorites'?{revision:1,places}:[],w=>{
        enableDialog(w);
        w.navigator.clipboard={writeText:async text=>{w.copied=text;}};
    },read('favorites.js'));
    await settle();
    $('favorites').click();
    await settle();
    const links=$('favoriteList').querySelectorAll('.favorite-link');
    assert.equal(links.length,2);
    assert.equal(links[0].getAttribute('aria-label'),'Link to Work');
    links[0].click();
    assert.equal($('favoriteDialog').open,false);
    assert.equal($('shortcutDialog').open,true);
    assert.equal($('shortcutTitle').textContent,'Work');
    assert.equal($('shortcutLink').href,'https://example.test/next?stop=Slussen&name=Work&lang=en');
    assert.equal($('openShortcut').href,$('shortcutLink').href);
    assert.equal($('openShortcut').textContent,'Open');
    $('copyShortcut').click();
    await settle();
    assert.equal(w.copied,$('shortcutLink').href);
    assert.equal($('shortcutStatus').textContent,'Link copied.');
    $('closeShortcut').click();
    $('favorites').click();
    await settle();
    $('favoriteList').querySelectorAll('.favorite-link')[1].click();
    const url=new w.URL($('shortcutLink').href);
    assert.equal(url.pathname,'/next');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
        stop:'Odenplan',to:'T-Centralen',name:'Hem & bort',lang:'en'
    });
    assert.equal($('shortcutStatus').textContent,'');
});


test('each delay filter selects only its band and recovers when data arrives',t=>{
    const {w,$}=page(t,'en',()=>[],()=>{},`
        window.updateVehicles=delays=>{
            snapshot={timestamp:Date.now()/1000,live:true,vehicles:delays.map((delay_seconds,i)=>({
                id:i,trip:String(i),mode:'bus',line:String(i),delay_seconds,lat:59.3429,lon:18.0491
            }))};
            map.getBounds=()=>({contains:()=>true});
            draw();
        };
    `);
    const buttons=Array.from($('delayKey').querySelectorAll('button'));
    const displayed=()=>Array.from(w.document.querySelectorAll('.vehicle .marker'),el=>el.textContent);
    assert.equal(buttons.length,5);
    w.updateVehicles([null,null]);
    buttons[0].click();
    assert.equal($('showLine').textContent,'Waiting for delays…');
    assert.deepEqual(displayed(),[]);
    w.updateVehicles([null,0,1,60,180,300,600]);
    buttons.forEach((button,index)=>{
        if(index)button.click();
        assert.deepEqual(displayed(),[String(index+2)]);
        assert.equal(button.getAttribute('aria-pressed'),'true');
    });
    $('lineNumber').value='3';
    $('lineNumber').oninput();
    assert.deepEqual(displayed(),[]);
    buttons[4].click();
    assert.deepEqual(displayed(),['3']);
});

test('the header filter takes a line, a destination or both',t=>{
    const {w,$}=page(t,'sv',()=>[],()=>{},`
        map.getBounds=()=>({contains:()=>true});
        snapshot={timestamp:Date.now()/1000,live:true,vehicles:[
            ['bus','4','Radiohuset'],['bus','4','Gullmarsplan'],['bus','43','Södra station'],['metro','13','Norsborg via Slussen'],
            ['bus','28','Port 73 via Brandbergen'],['tram','28S','Slussen'],['other','?','']
        ].map(([mode,line,destination],i)=>({id:i,trip:String(i),mode,line,destination,lat:59.3429,lon:18.0491+i/100}))};
    `);
    const displayed=text=>{
        $('lineNumber').value=text;
        $('lineNumber').oninput();
        return Array.from(w.document.querySelectorAll('.vehicle .marker'),el=>el.textContent).sort().join(' ');
    };
    for(const [text,lines] of [
        ['4','4 4'],['buss 4','4 4'],['Tunnelbana 4',''],['4 mot radio','4'],['linje 43','43'],['28s','28S'],['73',''],['port 73','28'],
        ['slussen','13 28S'],['tunnelbana','13'],['metro till slussen','13'],['sodra','43'],['Södra station','43'],['station söd','43'],['xyz','']
    ])assert.equal(displayed(text),lines,text);
    assert.ok($('showLine').disabled);
    $('clearLine').click();
    assert.equal($('lineNumber').value,'');
    assert.equal(w.document.querySelectorAll('.vehicle .marker').length,7);
    assert.ok($('clearLine').hidden && $('showLine').hidden);
});

test('location selects the nearest rail stop for suggestions and destination searches',async t=>{
    const calls=[];
    const {w,$}=page(t,'sv',(url,body)=>{
        if(url==='/api/stations')return stations;
        calls.push({url,body});
        return url==='/api/suggestions'?[]:{rows:[],message:'OK',intent:{}};
    },allowLocation);
    await settle();
    assert.equal($('fromStation').value,'Odenplan');
    assert.equal(calls[0].url,'/api/suggestions');
    assert.equal(calls[0].body.origin,'Odenplan');
    $('query').focus();
    $('query').value='Slu';
    $('query').dispatchEvent(new w.Event('input'));
    await settle();
    const option=$('stations').firstElementChild;
    assert.equal(option.textContent,'Slussen');
    assert.equal(option.querySelector('strong').textContent,'Slu');
    option.click();
    assert.equal($('query').value,'Slussen');
    assert.ok($('stations').hidden);
    w.document.querySelector('form').requestSubmit();
    await settle();
    assert.deepEqual(calls.find(c=>c.url==='/api/ask').body,{
        lat:59.34,lon:18.05,origin:'Odenplan',automatic:true,text:'Slussen',direction:''
    });
    $('clearQuery').click();
    assert.equal($('fromStation').value,'Odenplan');
    $('clearFrom').click();
    await settle();
    assert.equal(calls.at(-1).body.origin,'');
    assert.equal(calls.at(-1).body.automatic,false);
});

test('location selects the closest stop when no rail station is within 1 km',async t=>{
    // One degree of latitude is about 111 km: 0.0081 is 900 m and 0.0099 is 1.1 km.
    for(const [offset,expected] of [[.0081,'Rail'],[.0099,'Bus']]){
        const calls=[];
        const {$}=page(t,'sv',(url,body)=>{
            if(url==='/api/stations')return {names:['Bus','Far bus','Rail'],rail:[['Rail',59.34+offset,18.05]]};
            if(url==='/api/boarding-stops')return [
                ['Far bus',59.345,18.05],['Bus',59.3405,18.05],['Rail',59.34+offset,18.05]
            ];
            if(url==='/api/suggestions')calls.push(body);
            return [];
        },allowLocation);
        await settle();
        await settle();
        assert.equal($('fromStation').value,expected);
        $('locate').click();
        await settle();
        await settle();
        assert.equal($('fromStation').value,expected);
        assert.equal(calls.at(-1).origin,expected);
        assert.equal(calls.at(-1).automatic,true);
    }
});

test('filter both fields locally and select a station by keyboard or click',async t=>{
    let reads=0;
    const {w,$}=page(t,'sv',url=>{
        if(url!=='/api/stations')return [];
        reads++;
        return {names:['Årsta','Årstaberg','Södra station','T-Centralen']};
    });
    const from=$('fromStation'),to=$('query'),list=$('stations');
    const type=(field,text)=>{
        field.focus();
        field.value=text;
        field.dispatchEvent(new w.Event('input'));
    };
    const key=(field,key)=>field.dispatchEvent(new w.KeyboardEvent('keydown',{key}));
    type(from,'a');
    await settle();
    assert.equal(reads,0);
    type(from,'ars');
    await settle();
    assert.equal(list.childElementCount,2);
    assert.equal(from.getAttribute('aria-expanded'),'true');
    key(from,'ArrowDown');
    key(from,'ArrowDown');
    assert.equal(from.getAttribute('aria-activedescendant'),list.lastChild.id);
    key(from,'Enter');
    assert.equal(from.value,'Årstaberg');
    assert.ok(list.hidden);
    assert.equal(w.document.activeElement,to);
    type(to,'t cen');
    assert.equal(list.firstChild.textContent,'T-Centralen');
    key(to,'Escape');
    assert.equal(to.value,'t cen');
    assert.ok(list.hidden);
    type(to,'sodra');
    list.firstChild.click();
    assert.equal(to.value,'Södra station');
    type(to,'buss 4');
    assert.ok(list.hidden);
    assert.equal(reads,1);
});

test('both fields suggest saved places first and route using the stops and saved origin',async t=>{
    const calls=[];
    const places=[
        {name:'Åsen',stop:'Slussen',lat:59.3202,lon:18.072,meters:35},
        {name:'Jobbet',stop:'Odenplan',lat:59.341,lon:18.05,meters:12}
    ];
    const {w,$}=page(t,'sv',(url,body)=>{
        if(url==='/api/favorites')return {revision:1,places};
        if(url==='/api/stations')return {names:['Åsen','Åsenvägen']};
        if(url==='/api/ask'){
            calls.push(body);
            return {intent:{},rows:[],message:'OK'};
        }
        return [];
    },enableDialog,read('favorites.js'));
    await settle();
    const from=$('fromStation'),to=$('query'),list=$('stations');
    from.focus();
    from.value='as';
    from.dispatchEvent(new w.Event('input'));
    await settle();
    assert.equal(list.childElementCount,3);
    assert.equal(list.firstChild.textContent,'★ ÅsenSlussen · 35 m');
    assert.equal(list.firstChild.querySelector('strong').textContent,'Ås');
    assert.equal(list.children[1].textContent,'Åsen');
    for(const key of ['ArrowDown','Enter'])from.dispatchEvent(new w.KeyboardEvent('keydown',{key}));
    assert.equal(from.value,'Slussen');
    assert.match($('place').textContent,/Åsen/);
    assert.equal(w.document.activeElement,to);
    to.value='Jobbet';
    to.dispatchEvent(new w.Event('input'));
    list.firstChild.click();
    assert.equal(to.value,'Odenplan');
    assert.equal(from.value,'Slussen');
    assert.ok(list.hidden);
    w.document.querySelector('form').requestSubmit();
    await settle();
    assert.deepEqual(calls,[{lat:59.3202,lon:18.072,automatic:true,origin:'Slussen',text:'Odenplan',direction:''}]);
});

test('late favorites update the active field and remain usable while stations load',async t=>{
    const favorites=Promise.withResolvers(),stops=Promise.withResolvers();
    const {w,$}=page(t,'en',url=>{
        if(url==='/api/favorites')return favorites.promise;
        if(url==='/api/stations')return stops.promise;
        return [];
    },enableDialog,read('favorites.js'));
    const to=$('query'),list=$('stations');
    to.focus();
    to.value='ome';
    to.dispatchEvent(new w.Event('input'));
    favorites.resolve({revision:1,places:[{name:'Home',stop:'Slussen',lat:59.32,lon:18.07,meters:15}]});
    await settle();
    assert.equal(list.firstChild.getAttribute('aria-label'),'Favorite Home, Slussen, 15 m');
    for(const key of ['ArrowDown','Enter'])to.dispatchEvent(new w.KeyboardEvent('keydown',{key}));
    stops.resolve({names:['Omevägen']});
    await settle();
    assert.equal(to.value,'Slussen');
    assert.ok(list.hidden);
});

test('late stop names cannot restore a dismissed or superseded list',async t=>{
    const data=Promise.withResolvers();
    const {w,$}=page(t,'sv',()=>data.promise);
    const field=$('query');
    field.focus();
    for(const text of ['sl','slu','sl']){
        field.value=text;
        field.dispatchEvent(new w.Event('input'));
    }
    data.resolve(stations);
    await settle();
    assert.equal($('stations').childElementCount,2);
    field.blur();
    assert.ok($('stations').hidden);
    assert.equal(field.getAttribute('aria-expanded'),'false');
});

test('a selected origin shows grouped lines and sends the selected service directly',async t=>{
    const calls=[];
    const {w,$}=page(t,'sv',(url,body)=>{
        if(url==='/api/stations')return stations;
        if(url==='/api/suggestions')return [
            {mode:'bus',line:'53'},{mode:'train',line:'40'},
            {mode:'metro',line:'19'},{mode:'bus',line:'4'}
        ];
        calls.push(body);
        return {rows:[],message:'OK',intent:{}};
    });
    const from=$('fromStation');
    from.focus();
    from.value='Ode';
    from.dispatchEvent(new w.Event('input'));
    await settle();
    $('stations').firstChild.click();
    await settle();
    const buttons=Array.from($('examples').querySelectorAll('button'));
    assert.deepEqual(buttons.map(b=>b.getAttribute('aria-label')),[
        'Tunnelbana 19','Tåg 40','Buss 4','Buss 53'
    ]);
    assert.match($('examples').textContent,/Odenplan · närmaste 90 min/);
    buttons[1].click();
    await settle();
    assert.equal(calls[0].origin,'Odenplan');
    assert.deepEqual(calls[0].suggestion,{mode:'train',line:'40'});
    assert.equal(calls[0].automatic,false);
});

test('history switches from dated journeys to rolling stops and daily Trino totals',async t=>{
    const {w,$}=page(t,'sv',url=>url==='/api/history/totals'?{rows:[
        {day:'2026-12-15',reported:100,seconds:360,delayed:6},
        {day:'2026-12-16',reported:110,seconds:180,delayed:4}
    ]}:{rows:[],routes:[]},w=>{
        w.cancelAnimationFrame=()=>{};
        w.L.canvas=()=>({});
    },read('replay.js'));
    $('history').click();
    $('byStop').click();
    await settle();
    assert.ok($('serviceDay').hidden);
    assert.match($('stationControls').textContent,/senaste 24 timmarna/);
    $('byTotals').click();
    await settle();
    assert.ok($('routeFilters').hidden);
    const bars=$('historyRows').querySelectorAll('.day-total');
    assert.equal(bars.length,2);
    assert.equal($('totalMetric').value,'delayed');
    assert.equal(bars[0].querySelector('time').textContent,'15/12');
    assert.equal(bars[0].querySelector('i').style.height,'100%');
    assert.equal(Math.round(parseFloat(bars[1].querySelector('i').style.height)),67);
    assert.equal($('historyRows').querySelector('strong').textContent,'4');
    bars[0].click();
    assert.equal($('historyRows').querySelector('strong').textContent,'6');
    $('totalMetric').value='seconds';
    $('totalMetric').dispatchEvent(new w.Event('change'));
    assert.equal($('historyRows').querySelector('strong').textContent,'6 min');
    const minutes=$('historyRows').querySelectorAll('.day-total');
    assert.equal(minutes[1].querySelector('i').style.height,'50%');
    minutes[0].dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight'}));
    assert.equal($('historyRows').querySelector('strong').textContent,'3 min');
    assert.match($('historyRows').querySelector('small').textContent,/110 rapporterade/);
    $('byTrip').click();
    assert.ok(!$('serviceDay').hidden && !$('routeFilters').hidden);
    assert.ok($('totalControls').hidden);
});

test('a saved link reopens current departures under the app path and keeps the selected language',async t=>{
    const route={from:'Årsta & Ö',to:'T-Centralen'};
    const searches=[];
    let shared,copied;
    const handle=(path,body)=>{
        if(path.endsWith('/stations'))return {names:Object.values(route)};
        if(path.endsWith('/boarding-stops'))return [[route.from,59.31,18.05]];
        if(path.endsWith('/ask')){
            searches.push(body);
            return {route,message:'Result '+searches.length,intent:{},rows:[]};
        }
        return [];
    };
    const {w,$}=page(t,'en',handle,w=>{
        enableDialog(w);
        w.navigator.share=async data=>{shared=data.url;};
        w.navigator.clipboard={writeText:async url=>{copied=url;}};
    },'','https://example.test/apps/transitmap/?lang=en&extra=omit');
    $('fromStation').value=route.from;
    $('query').value=route.to;
    w.document.querySelector('form').requestSubmit();
    await settle();
    const link=w.location.href;
    assert.equal(link,'https://example.test/apps/transitmap/?lang=en&from=%C3%85rsta+%26+%C3%96&to=T-Centralen');
    assert.equal($('saveJourney').hidden,false);
    $('saveJourney').click();
    assert.ok($('journeyDialog').open);
    assert.equal($('journeyLink').href,link);
    $('copyJourney').click();
    $('shareJourney').click();
    await settle();
    assert.equal(shared,link);
    assert.equal(copied,link);
    assert.equal($('copyStatus').textContent,'Link copied.');
    assert.equal(new URL($('language').href).searchParams.get('from'),route.from);
    $('closeJourney').click();
    $('clearQuery').click();
    assert.ok($('saveJourney').hidden);
    assert.equal(w.location.search,'?lang=en');
    const reopened=page(t,'en',handle,allowLocation,'',link);
    await settle();
    assert.equal(reopened.$('fromStation').value,route.from);
    assert.equal(reopened.$('query').value,route.to);
    assert.equal(reopened.$('message').textContent,'Result 2');
    assert.equal(reopened.w.location.href,link);
    assert.deepEqual(searches[1],{origin:route.from,text:route.to,lat:59.31,lon:18.05,automatic:false,direction:''});
});

test('invalid links and links superseded by edits do not run a search',async t=>{
    let requests=0;
    const pending=Promise.withResolvers();
    const handle=path=>{
        if(path==='/api/stations')return pending.promise;
        if(path==='/api/ask')requests++;
        return [];
    };
    const open=to=>page(t,'sv',handle,enableDialog,'','https://example.test/?from=Odenplan&to='+to);
    const invalid=open('Unknown');
    const edited=open('Slussen');
    edited.$('query').value='T-Centralen';
    edited.$('query').dispatchEvent(new edited.w.Event('input'));
    pending.resolve(stations);
    await settle();
    assert.equal(requests,0);
    assert.match(invalid.$('message').textContent,/hållplats i länken saknas/);
    assert.equal(edited.$('query').value,'T-Centralen');
});

test('connecting journeys show line colours, change time, estimates and map pins',async t=>{
    let queries=0;
    const {w,$}=page(t,'sv',url=>{
        if(url!=='/api/ask')return [];
        queries++;
        const first={line:'14',mode:'metro',destination:'Mörby centrum via T-Centralen',
            lat:59.31,lon:18.02,stop_name:'Liljeholmen',dep:1000,leaves:1000,arrival:1400,
            predicted:true,target_name:'Slussen',expected:1000};
        const last={line:'17',mode:'metro',destination:'Skarpnäck',stop_name:'Slussen',
            lat:59.32,lon:18.07,dep:1580,expected:1640,leaves:1640,arrival:1700,predicted:true,
            target_name:'Medborgarplatsen',end_lat:59.315,end_lon:18.073};
        return {message:'Medborgarplatsen · 1 byte',changes:1,rows:[first,last],
            route:{from:'Liljeholmen',to:'Medborgarplatsen'}};
    },enableDialog);
    $('fromStation').value='Liljeholmen';
    $('query').value='Medborgarplatsen';
    w.document.querySelector('form').requestSubmit();
    await settle();
    assert.match($('message').textContent,/1 byte/);
    $('saveJourney').click();
    assert.equal($('shareJourney').hidden,true);
    $('copyJourney').click();
    await settle();
    assert.equal($('manualCopy').value,'https://example.test/?from=Liljeholmen&to=Medborgarplatsen');
    $('closeJourney').click();
    const text=$('results').textContent;
    assert.match(text,/Röda linjen mot Mörby centrum via T-Centralen/);
    assert.match(text,/Byt vid Slussen · 4 min för byte/);
    assert.match(text,/Gröna linjen mot Skarpnäck/);
    assert.match(text,/Medborgarplatsen.*Beräknad/);
    assert.equal(w.document.querySelectorAll('.boarding').length,3);
    $('results').querySelector('.journey-actions button:last-child').click();
    await settle();
    assert.equal(queries,2);
    assert.equal(w.document.querySelectorAll('.boarding').length,3);
});

test('stop popup filters the selected station independently of the map',async t=>{
    const stop={stop_name:'City & Park',lat:59.34,lon:18.05,scheduled:3,reported:2,
        median:315,maximum:600,delay_counts:[0,1,0,0,0,1]};
    const lines=[
        {mode:'metro',line:'4',reported:1,scheduled:1,median:600,maximum:600,delay_counts:[0,0,0,0,0,1]},
        {mode:'bus',line:'4',reported:1,scheduled:2,median:30,maximum:30,delay_counts:[0,1,0,0,0,0]}
    ];
    const requests=[];
    const {w,$}=page(t,'sv',(url,body,params)=>{
        if(params.get('view')==='station_routes')return {routes:[...lines,{mode:'tram',line:'9'}]};
        if(params.get('view')==='stations'){
            if(!params.has('stop_name'))return {rows:[stop]};
            requests.push(params.get('stop_name'));
            return {rows:[{...stop,lines}]};
        }
        return {rows:[],routes:[]};
    },w=>{
        w.cancelAnimationFrame=()=>{};
        w.L.canvas=()=>({});
        w.L.circleMarker=()=>({bindTooltip(){return this},on(){return this},addTo(){}});
    },read('replay.js'));
    w.mapForTest.fire('stopHistory',{station:stop});
    await settle();
    const card=w.document.querySelector('.station-summary');
    const select=card.querySelector('select');
    assert.deepEqual(Array.from(select.options,o=>o.text),['Alla linjer','Buss 4','Tunnelbana 4']);
    const choose=value=>{
        select.value=value;
        select.dispatchEvent(new w.Event('change'));
        return card.querySelector('.station-stats b').textContent;
    };
    assert.equal(choose('bus|4'),'+30 s');
    assert.match(card.textContent,/1\/2 avgångar/);
    assert.equal(card.querySelectorAll('tbody tr')[1].lastChild.textContent.replace(/\s/g,''),'100%');
    assert.equal(choose('metro|4'),'+10 min');
    assert.match(card.textContent,/1\/1 avgångar/);
    assert.equal(choose(''),'+5 min 15 s');
    assert.equal($('route').value,'');
    assert.deepEqual(requests,['City & Park']);
});

test('daily chart handles empty, zero, unreported and long histories',async t=>{
    const rows=[];
    const {w,$}=page(t,'en',url=>url==='/api/history/totals'?{rows}:{rows:[],routes:[]},w=>{
        w.cancelAnimationFrame=()=>{};
        w.L.canvas=()=>({});
    },read('replay.js'));
    $('history').click();
    $('byTotals').click();
    await settle();
    assert.match($('coverage').textContent,/Waiting for the first daily update/);
    assert.equal($('historyRows').childElementCount,0);
    rows.push({day:'2026-01-01',reported:10,seconds:0,delayed:0});
    $('byTotals').click();
    await settle();
    assert.equal($('historyRows').querySelector('strong').textContent,'0');
    assert.equal($('historyRows').querySelector('i').style.height,'0%');
    for(let i=1;i<365;i++){
        const day=new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10);
        rows.push({day,reported:600000,seconds:0,delayed:522512});
    }
    rows.push({day:'2027-01-01',reported:0,seconds:null,delayed:0});
    $('byTotals').click();
    await settle();
    const chart=$('historyRows');
    assert.equal(chart.querySelectorAll('.day-total').length,13);
    assert.match($('coverage').textContent,/Month/);
    $('totalPeriod').value='day';
    $('totalPeriod').dispatchEvent(new w.Event('change'));
    assert.equal($('trendRange').textContent,'331–366 / 366');
    $('olderTotals').click();
    assert.equal($('trendRange').textContent,'295–330 / 366');
    $('newerTotals').click();
    const bars=chart.querySelectorAll('.day-total');
    assert.equal(bars.length,36);
    assert.equal(chart.querySelectorAll('.trend-scale span').length,4);
    bars[35].click();
    assert.equal(chart.querySelector('strong').textContent,'–');
    assert.ok(bars[35].title.includes('0 reported departures'));
    bars[35].dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft'}));
    assert.equal(chart.querySelector('strong').textContent,'522,512');
    assert.equal(chart.querySelector('.trend-detail time').textContent,'2026-12-31');
    assert.equal(chart.querySelectorAll('[aria-pressed=true]').length,1);
    assert.equal(chart.querySelectorAll('button[tabindex="0"]').length,1);
});

test('calendar totals keep all service days across weeks, leap days and years',()=>{
    const {trendGroups}=require('../app/static/replay.js');
    const daily=Array.from({length:1000},(_,i)=>({
        day:new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10),reported:8,delayed:3,seconds:72
    }));
    const weeks=trendGroups(daily.slice(0,100),'auto');
    assert.equal(weeks.period,'week');
    assert.equal(weeks.groups.length,15);
    assert.equal(weeks.groups[0].end,'2024-01-07');
    assert.equal(weeks.groups.at(-1).delayed,6);
    const months=trendGroups(daily,'auto');
    assert.equal(months.period,'month');
    assert.equal(months.groups.length,33);
    assert.equal(months.groups[1].days,29);
    for(const field of ['reported','delayed','seconds']){
        assert.equal(months.groups.reduce((n,r)=>n+r[field],0),1000*daily[0][field]);
    }
    assert.deepEqual(trendGroups(daily,'year').groups.map(r=>r.days),[366,365,269]);
});

test('a manual origin survives delayed station data and another location fix',async t=>{
    const pending=Promise.withResolvers();
    const asks=[];
    const {w,$}=page(t,'en',(url,body)=>{
        if(url==='/api/stations')return pending.promise;
        if(url==='/api/suggestions')return [];
        asks.push(body);
        return {rows:[],message:'OK',intent:{}};
    },allowLocation);
    await settle();
    const from=$('fromStation');
    assert.equal(from.labels[0].textContent,'From');
    assert.equal($('query').labels[0].textContent,'To');
    from.value='Slussen';
    from.dispatchEvent(new w.Event('input'));
    pending.resolve(stations);
    await settle();
    $('locate').click();
    await settle();
    assert.equal(from.value,'Slussen');
    $('query').value='Odenplan';
    w.document.querySelector('form').requestSubmit();
    await settle();
    assert.equal(asks[0].origin,'Slussen');
    assert.equal(asks[0].automatic,false);
    $('clearFrom').click();
    assert.equal($('query').value,'Odenplan');
    assert.equal($('message').textContent,'');
});

test('without location permission the origin stays empty until explicitly selected',async t=>{
    let requests=0;
    const {w,$}=page(t,'sv',()=>[],w=>{
        w.navigator.permissions={query:async()=>({state:'denied'})};
        w.navigator.geolocation={getCurrentPosition(){requests++;}};
    });
    await settle();
    w.mapForTest.fire('click',{latlng:w.L.latLng(59.34,18.05)});
    await settle();
    assert.equal(requests,0);
    assert.equal($('fromStation').value,'');
});

for(const lang of ['sv','en']){
    test(lang+' suggestions follow the selected place, preserve direction and clear results',async t=>{
        const calls=[];
        const line={mode:'bus',line:'42'};
        const row={...line,stop_name:'Odenplan',destination:'Radiohuset',lat:59.3429,lon:18.0491,dep:12345};
        const {w,$}=page(t,lang,(url,body)=>{
            if(url==='/api/suggestions')return body.lat===59.34?[line]:[];
            if(url==='/api/boarding-stops')return [];
            calls.push(body);
            return {rows:[row],choose:!body.direction,message:'OK',intent:line};
        });
        const select=lat=>w.mapForTest.fire('click',{latlng:w.L.latLng(lat,18.05)});
        select(59.34);
        await settle();
        const button=$('examples').querySelector('button');
        assert.equal(button.textContent,lang==='sv'?'Buss 42':'Bus 42');
        button.click();
        await settle();
        assert.deepEqual(calls[0].suggestion,line);
        $('results').firstChild.click();
        await settle();
        assert.equal(calls[1].direction,'Radiohuset');
        assert.deepEqual(calls[1].suggestion,line);
        assert.ok(w.document.querySelector('.boarding'));
        $('lineNumber').value='17';
        $('clearQuery').click();
        assert.equal($('lineNumber').value,'17');
        assert.equal($('query').value,'');
        assert.equal($('message').textContent,'');
        assert.equal($('results').childElementCount,0);
        assert.equal(w.document.querySelector('.boarding'),null);
        assert.ok(w.document.querySelector('.origin-dot'));
        select(59.7);
        await settle();
        assert.equal(calls.length,2);
        assert.equal($('examples').querySelector('button'),null);
        assert.ok($('examples').textContent);
    });
}

test('Escape clears a pending typed query without restoring a late answer',async t=>{
    const answer=Promise.withResolvers();
    const {w,$}=page(t,'sv',url=>url==='/api/ask'?answer.promise:[]);
    $('query').value='Buss 4';
    $('query').dispatchEvent(new w.Event('input'));
    w.document.querySelector('form').requestSubmit();
    assert.ok($('message').textContent);
    $('query').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));
    answer.resolve({intent:{},rows:[],message:'Too late'});
    await settle();
    assert.equal($('message').textContent,'');
    assert.equal($('query').value,'');
    assert.ok($('clearQuery').hidden);
});

test('right-clicking a stop on the map offers its delay history, elsewhere a favorite place',async t=>{
    const {w,$}=page(t,'sv',url=>url==='/api/boarding-stops'?[['Odenplan',59.3429,18.0491]]:[]);
    await settle();
    const history=[],places=[];
    w.mapForTest.on('stopHistory',e=>history.push(e.station));
    w.mapForTest.on('savePlace',e=>places.push(e.latlng));
    const press=async(lat,lon)=>{
        const originalEvent=new w.MouseEvent('contextmenu',{cancelable:true});
        w.mapForTest.fire('contextmenu',{latlng:w.L.latLng(lat,lon),originalEvent});
        await settle();
    };
    await press(59.34291,18.0491);
    assert.ok('open' in $('stopMenu').dataset);
    assert.equal($('menuStation').textContent,'Odenplan');
    $('delayHistory').click();
    assert.ok(!('open' in $('stopMenu').dataset));
    assert.equal(history.length,1);
    assert.equal(history[0].stop_name,'Odenplan');
    assert.equal(history[0].lat,59.3429);
    assert.equal(places.length,0);
    await press(59.33,18.0);
    assert.ok(!('open' in $('stopMenu').dataset));
    assert.equal(places.length,1);
});

test('clicking or right-clicking near a stop selects it as From',async t=>{
    const {w,$}=page(t,'en',url=>url==='/api/boarding-stops'?[
        ['Odenplan',59.3429,18.0491],['Slussen',59.32,18.07]
    ]:[]);
    await settle();
    w.mapForTest.fire('click',{latlng:w.L.latLng(59.3201,18.0701)});
    await settle();
    assert.equal($('fromStation').value,'Slussen');
    const event=new w.MouseEvent('contextmenu',{cancelable:true});
    w.mapForTest.fire('contextmenu',{latlng:w.L.latLng(59.34291,18.0491),originalEvent:event});
    await settle();
    assert.equal(event.defaultPrevented,true);
    assert.equal($('fromStation').value,'Odenplan');
    w.mapForTest.fire('click',{latlng:w.L.latLng(59.33,18.0)});
    await settle();
    assert.equal($('fromStation').value,'');
});

test('in Historik a tap on a stop opens its delays, and the next tap moves on',async t=>{
    const line={mode:'bus',line:'4',reported:2,scheduled:3,median:60,maximum:120,delay_counts:[0,0,2,0,0,0]};
    const train={mode:'train',line:'43',reported:0,scheduled:5,median:null,maximum:null,delay_counts:[0,0,0,0,0,0]};
    const stops=[
        {...line,stop_name:'Odenplan',lat:59.3429,lon:18.0491,lines:[line]},
        {...train,stop_name:'Älvsjö',lat:59.2785,lon:18.0108,lines:[train]}
    ].map(({mode,line,...stop})=>stop);
    const {w,$}=page(t,'sv',(url,body,params)=>{
        if(url==='/api/boarding-stops')return stops.map(s=>[s.stop_name,s.lat,s.lon]);
        if(params.get('view')==='station_routes')return {routes:[line,train]};
        if(params.get('view')==='stations'){
            const name=params.get('stop_name');
            return {rows:name?stops.filter(s=>s.stop_name===name):stops.map(({lines,...s})=>s)};
        }
        return {rows:[],routes:[]};
    },w=>{
        w.cancelAnimationFrame=()=>{};
        w.L.canvas=()=>({});
        w.L.circleMarker=()=>({bindTooltip(){return this},on(){return this},addTo(){}});
    },read('replay.js'));
    const tap=async stop=>{
        w.mapForTest.fire('click',{latlng:w.L.latLng(stop.lat,stop.lon)});
        for(let i=0;i<4;i++)await settle();
    };
    const card=()=>[...w.document.querySelectorAll('.station-summary')].at(-1);
    $('history').click();
    $('byTotals').click();
    await settle();
    w.mapForTest.setView([59.3429,18.0491],11,{animate:false});
    await tap(stops[0]);
    assert.equal($('byTotals').getAttribute('aria-pressed'),'true');
    w.mapForTest.setView([59.3429,18.0491],16,{animate:false});
    await tap(stops[0]);
    assert.equal($('byStop').getAttribute('aria-pressed'),'true');
    assert.equal(card().querySelector('strong').textContent,'Odenplan');
    assert.ok(!card().querySelector('.no-reports'));
    await tap(stops[1]);
    assert.equal(card().querySelector('strong').textContent,'Älvsjö');
    assert.equal($('filterStops').value,'Älvsjö');
    assert.match(card().querySelector('.no-reports').textContent,/pendeltåg/);
});

test('a long press on the map acts once as a right-click, a drag does not',async t=>{
    const {w}=page(t,'sv',()=>[]);
    await settle();
    const el=w.mapForTest.getContainer();
    let presses=0,clicks=0;
    w.mapForTest.on('contextmenu',()=>presses++);
    el.addEventListener('click',()=>clicks++);
    const send=(type,x=50)=>el.dispatchEvent(Object.assign(
        new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:50}),{pointerType:'touch',isPrimary:true}
    ));
    const held=()=>new Promise(resolve=>setTimeout(resolve,650));
    send('pointerdown');
    await held();
    send('contextmenu');
    send('pointerup');
    send('click');
    assert.deepEqual([presses,clicks],[1,0]);
    send('pointerdown');
    send('pointermove',90);
    await held();
    send('pointerup');
    send('pointerdown');
    send('pointerup');
    send('click');
    assert.deepEqual([presses,clicks],[1,1]);
});

test('a long press on a stop opens its delays at once, a drag does not',async t=>{
    const {w}=page(t,'sv',()=>[]);
    await settle();
    const el=w.document.createElement('div');
    w.document.body.append(el);
    const station={stop_name:'Odenplan',lat:59.34291,lon:18.0491};
    w.stopActionsForTest(el,station);
    const opened=[];
    let clicks=0;
    w.mapForTest.off('stopHistory').on('stopHistory',e=>opened.push(e.station.stop_name));
    el.addEventListener('click',()=>clicks++);
    const send=(type,x=50)=>el.dispatchEvent(Object.assign(
        new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:50}),{pointerType:'touch',isPrimary:true}
    ));
    const held=()=>new Promise(resolve=>setTimeout(resolve,550));
    // An iPhone: no contextmenu event.
    send('pointerdown');
    await held();
    send('pointerup');
    send('click');
    assert.deepEqual([opened.length,clicks],[1,0]);
    // Android: its contextmenu can come before our timer.
    send('pointerdown');
    send('contextmenu');
    await held();
    send('pointerup');
    send('click');
    assert.deepEqual([opened.length,clicks],[2,0]);
    send('pointerdown');
    send('pointermove',90);
    await held();
    send('pointerup');
    assert.equal(opened.length,2);
    assert.equal(opened[0],'Odenplan');
});

test('a press on a stop name finds that stop, a press on a dot finds the dot',async t=>{
    const {w}=page(t,'sv',()=>[['Frejgatan',59.3440,18.0491],['Odenplan',59.3429,18.0491]]);
    await settle();
    w.mapForTest.fire('contextmenu',{latlng:w.L.latLng(59.3429,18.0491),originalEvent:new w.MouseEvent('contextmenu')});
    await settle();
    let labels=[];
    w.glForTest={getLayer:()=>true,project:()=>({x:0,y:0}),queryRenderedFeatures:()=>labels};
    const label=name=>({geometry:{type:'Point',coordinates:[18.0491,59.3435]},properties:{name}});
    const at=(lat,lon)=>w.stationAtForTest(w.L.latLng(lat,lon))?.name;
    assert.equal(at(59.3440,18.0560),undefined);
    labels=[label('Frejgatan')];
    assert.equal(at(59.3440,18.0560),'Frejgatan');
    assert.equal(at(59.3429,18.0491),'Odenplan');
    labels=[{geometry:{type:'Point',coordinates:[18.2,59.5]},properties:{name:'Frejgatan'}}];
    assert.equal(at(59.3440,18.0560),undefined);
});

test('the header button names the view it leads to',async t=>{
    for(const [lang,replay] of [['sv','Historik'],['en','Replay']]){
        const {w,$}=page(t,lang,()=>({rows:[],routes:[]}),w=>{
            w.cancelAnimationFrame=()=>{};
            w.L.canvas=()=>({});
        },read('replay.js'));
        await settle();
        const button=$('history');
        assert.equal(button.textContent,replay);
        button.click();
        assert.equal(button.textContent,'Live');
        assert.ok(w.document.body.classList.contains('replaying'));
        $('live').click();
        assert.equal(button.textContent,replay);
        assert.ok(!w.document.body.classList.contains('replaying'));
    }
});
