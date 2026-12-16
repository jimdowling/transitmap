const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const read=file=>fs.readFileSync(path.join(__dirname,'../app/static',file),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function page(t,lang,handle,configure=()=>{}){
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
    w.eval(read('delays.js')+'\n'+read('map.js')+'\nwindow.mapForTest=map;');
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
    assert.equal($('stations').options[0].value,'Slussen');
    $('query').value='Slussen';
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
