const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const read=file=>fs.readFileSync(path.join(__dirname,'../app/static',file),'utf8');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
const bus={id:'b1',trip:'t1',date:'20270101',regional:false,mode:'bus',line:'4',destination:'Radiohuset',
    lat:59.34,lon:18.05,delay_seconds:200};

async function page(t,{lang='sv',vehicles=[bus],engine}={}){
    const dom=new JSDOM(read('index.html'),{url:'https://example.test/?lang='+lang,runScripts:'outside-only'});
    const w=dom.window,now=()=>Math.floor(Date.now()/1000);
    t.after(()=>w.close());
    const state={vehicles,calls:[]};
    Object.defineProperty(w.document,'hidden',{value:false});
    w.matchMedia=()=>({matches:false});
    w.Element.prototype.animate=()=>({cancel(){}});
    w.eval(read('vendor/leaflet.js'));
    w.L.maplibreGL=()=>({addTo(){return {getMaplibreMap:()=>undefined};}});
    w.fetch=async url=>({ok:true,json:async()=>{
        if(url.pathname==='/api/map')return {live:true,timestamp:now(),positions:now(),updates:now(),timetable:'2027-01-01',
            vehicles:state.vehicles.map(v=>({seen:now()-5,...v}))};
        if(url.pathname==='/api/trip')return [{stop_name:'Odenplan',stop_id:'1',lat:59.343,lon:18.049,line:'4',mode:'bus',
            destination:'Radiohuset',dep:now()+60,expected:now()+260,pickup:true}];
        return [];
    }});
    // The engine draws with WebGL, which jsdom lacks: this one notes what the page asks of it.
    w.engineForTest=async()=>{
        if(engine)throw engine;
        return {open:async(canvas,events)=>{
            state.events=events;
            const note=name=>(...args)=>{state.calls.push([name,...args]);return true;};
            const city={follow:note('follow'),release:note('release'),overview:note('overview'),aim:note('aim'),update:note('update'),
                centre:()=>({lat:59.3,lon:18.1}),where:()=>({lat:59.35,lon:18.06,underground:false})};
            Object.defineProperty(city,'paused',{set:v=>state.calls.push(['paused',v])});
            Object.defineProperty(city,'light',{set:v=>state.calls.push(['light',v])});
            events.onLoad(1);
            return city;
        }};
    };
    w.eval(read('delays.js')+'\n'+read('map.js')+'\nwindow.mapForTest=map;window.refreshForTest=refresh;\n'
        +read('map3d.js').replace('import(new URL(','window.engineForTest(new URL('));
    await settle();
    return Object.assign(state,{w,$:id=>w.document.getElementById(id),
        card:()=>w.document.querySelector('.vehicle-card'),
        tap:async v=>{w.mapForTest.fire('vehicle',{vehicle:v});await settle();},
        refresh:async()=>{w.refreshForTest();await settle();},
        names:()=>state.calls.map(c=>c[0])});
}

for(const [seconds,sv,en] of [
    [200,'3 min försenad','3 min late'],[-120,'2 min före tidtabellen','2 min early'],
    [40,'I tid','On time'],[null,'Ingen uppgift om försening','No delay reported']
]){
    test('a tapped vehicle shows its delay: '+en,async t=>{
        for(const [lang,text] of [['sv',sv],['en',en]]){
            const p=await page(t,{lang});
            await p.tap({...bus,delay_seconds:seconds});
            assert.equal(p.card().querySelector('.vehicle-delay').textContent,text);
            assert.equal(p.card().querySelector('strong').textContent,'Radiohuset');
            assert.equal(p.card().querySelector('.follow').textContent,lang==='sv'?'Följ i 3D':'Follow in 3D');
        }
    });
}

test('following, stopping and returning to the 2D map',async t=>{
    const p=await page(t),body=p.w.document.body;
    await p.tap(bus);
    p.card().querySelector('.follow').click();
    await settle();
    assert.ok(body.classList.contains('three'));
    assert.ok(p.$('map').inert);
    assert.deepEqual(p.calls.find(c=>c[0]==='follow'),['follow','b1']);
    assert.deepEqual(p.calls.find(c=>c[0]==='aim'),['aim','b1',59.343,18.049]);
    assert.match(p.$('ride').textContent,/3 min försenad/);
    assert.match(p.$('ride').textContent,/Nästa: Odenplan \d\d:\d\d/);
    const stop=p.$('ride').querySelector('.follow');
    assert.equal(stop.textContent,'Sluta följa');
    stop.click();
    assert.ok(body.classList.contains('three'),'the 3D map stays');
    assert.ok(p.$('ride').hidden);
    p.$('wholeCity').click();
    assert.ok(p.names().includes('overview'));
    p.$('flat').click();
    assert.ok(!body.classList.contains('three'));
    assert.ok(!p.$('map').inert);
    assert.deepEqual(p.calls.at(-1),['paused',true]);
    assert.ok(Math.abs(p.w.mapForTest.getCenter().lat-59.3)<.001,'the 2D map opens where the 3D map was');
});

test('the 3D light follows the sun until day or night is chosen, and the choice is kept',async t=>{
    const p=await page(t),pressed=()=>p.w.document.querySelector('#light [aria-pressed=true]').textContent;
    const sent=()=>p.calls.filter(c=>c[0]==='light').map(c=>c[1]);
    const open=async()=>{await p.tap(bus);p.card().querySelector('.follow').click();await settle();};
    assert.equal(pressed(),'Nu');
    await open();
    assert.deepEqual(sent(),['now']);
    p.$('light').querySelector('[data-light=night]').click();
    assert.equal(pressed(),'Natt');
    assert.deepEqual(sent(),['now','night']);
    assert.equal(p.w.localStorage.getItem('light3d'),'night');
    p.events.onLost();
    p.$('flat').click();
    p.$('light').querySelector('[data-light=day]').click();
    await open();
    assert.deepEqual(sent(),['now','night','day'],'a map that opens again gets the chosen light');
});

test('another vehicle can be picked in 3D and followed',async t=>{
    const metro={...bus,id:'m1',mode:'metro',line:'19',destination:'Hässelby strand',delay_seconds:0};
    const p=await page(t,{vehicles:[bus,metro]});
    await p.tap(bus);
    p.card().querySelector('.follow').click();
    await settle();
    p.events.onPick('m1');
    await settle();
    assert.match(p.$('ride').textContent,/Hässelby strand/);
    const follow=p.$('ride').querySelector('.follow');
    assert.equal(follow.textContent,'Följ');
    follow.click();
    assert.deepEqual(p.calls.filter(c=>c[0]==='follow').at(-1),['follow','m1']);
    assert.equal(follow.textContent,'Sluta följa');
});

test('the header filter applies in 3D and keeps the followed vehicle',async t=>{
    const metro={...bus,id:'m1',mode:'metro',line:'19',destination:'Hässelby strand'};
    const p=await page(t,{vehicles:[bus,metro,{...bus,id:'b2',line:'2',destination:'Norrtull'}]});
    const sent=()=>{const [,list,atOnce]=p.calls.filter(c=>c[0]==='update').at(-1);return [Array.from(list,v=>v.id).join(' '),atOnce];};
    const type=text=>{p.$('lineNumber').value=text;p.$('lineNumber').oninput();};
    await p.tap(bus);
    p.card().querySelector('.follow').click();
    await settle();
    assert.deepEqual(sent(),['b1 m1 b2',true]);
    type('hässelby');
    assert.deepEqual(sent(),['b1 m1',true]);
    await p.refresh();
    assert.deepEqual(sent(),['b1 m1',undefined]);
    p.$('ride').querySelector('.follow').click();
    type('999');
    assert.deepEqual(sent(),['',true]);
    assert.match(p.$('stageNote').textContent,/Inga fordon/);
    p.$('clearLine').click();
    assert.ok(p.$('stageNote').hidden);
    assert.deepEqual(sent(),['b1 m1 b2',true]);
});

test('a vehicle that stops reporting ends the ride and says so',async t=>{
    const p=await page(t);
    await p.tap(bus);
    p.card().querySelector('.follow').click();
    await settle();
    p.vehicles=[];
    await p.refresh();
    p.events.onEnd('gone');
    assert.ok(p.$('ride').hidden);
    assert.match(p.$('stageNote').textContent,/sänder inte längre/);
    assert.ok(p.w.document.body.classList.contains('three'));
});

test('a vehicle outside the model cannot be followed',async t=>{
    const far={...bus,lat:59.76,lon:18.70};
    const p=await page(t,{vehicles:[far]});
    await p.tap(far);
    assert.ok(p.card().querySelector('.follow').disabled);
    assert.match(p.card().textContent,/Utanför 3D-kartan/);
});

for(const [reason,text] of [['software',/WebGL 2/],['no such tile',/kunde inte laddas/]]){
    test('3D that cannot open says why and leads back: '+reason,async t=>{
        const p=await page(t,{engine:new Error(reason)});
        await p.tap(bus);
        p.card().querySelector('.follow').click();
        await settle();
        assert.match(p.$('stageNote').textContent,text);
        p.$('flat').click();
        assert.ok(!p.w.document.body.classList.contains('three'));
        assert.ok(p.$('stageNote').hidden);
    });
}
