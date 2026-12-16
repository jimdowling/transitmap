const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const read=file=>fs.readFileSync(path.join(__dirname,'../app/static',file),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function page(t,lang,handle,configure=()=>{},extra=''){
    const dom=new JSDOM(read('index.html'),{url:'https://example.test/?lang='+lang,runScripts:'outside-only'});
    const w=dom.window;
    t.after(()=>w.close());
    w.eval(read('vendor/leaflet.js'));
    w.L.maplibreGL=()=>({addTo(){}});
    w.fetch=async(url,options)=>{
        const data=await handle(url.pathname,options.body?JSON.parse(options.body):null);
        return {ok:true,json:async()=>data};
    };
    configure(w);
    w.eval(read('delays.js')+'\n'+read('map.js')+'\nwindow.mapForTest=map;\n'+extra);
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
    assert.match($('stationControls').textContent,/senaste 72 timmarna/);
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
    const bars=chart.querySelectorAll('.day-total');
    assert.equal(bars.length,366);
    assert.equal(chart.querySelectorAll('.trend-scale span').length,4);
    assert.equal(chart.querySelector('strong').textContent,'–');
    assert.ok(bars[365].title.includes('0 reported departures'));
    bars[365].dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft'}));
    assert.equal(chart.querySelector('strong').textContent,'522,512');
    assert.equal(chart.querySelector('.trend-detail time').textContent,'2026-12-31');
    assert.equal(chart.querySelectorAll('[aria-pressed=true]').length,1);
    assert.equal(chart.querySelectorAll('button[tabindex="0"]').length,1);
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
