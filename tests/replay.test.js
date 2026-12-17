const {test}=require('node:test');
const assert=require('node:assert/strict');
const {delayText,delayBand,setVehicleDelay}=require('../app/static/delays.js');
const {delayColor,timeline,progressAt,matchingStation,delayShares}=require('../app/static/replay.js');

test('delay shares use reported departures, including small shares and empty groups',()=>{
    assert.deepEqual(delayShares([0,0,0,0,0,0],'sv'),[]);
    const groups=delayShares([3,1,1,1,0,2],'sv');
    assert.deepEqual(groups.map(b=>b.share),[0.375,0.125,0.125,0.125,0,0.25]);
    assert.equal(groups[0].label.replace(/\s/g,''),'37,5%');
    assert.equal(delayShares([1999,1,0,0,0,0],'en')[1].label,'<0.1%');
});

test('stop history uses the nearest matching station even when live and archive IDs differ',()=>{
    const stop={stop_name:'Odenplan',lat:59.34,lon:18.05,stop_id:'live'};
    const near={...stop,stop_name:'ODENPLAN',lat:59.3402,stop_id:'regional'};
    const unrelated=[{...stop,stop_name:'Stockholm Odenplan'},{...stop,lat:59.42}];
    assert.equal(matchingStation([...unrelated,{...stop,lat:59.342},near],stop),near);
    assert.equal(matchingStation(unrelated,stop),null);
    assert.equal(matchingStation([],stop),null);
});

test('distinguish missing, early, on-time and delayed departures',()=>{
    assert.equal(delayText(null),'–');
    assert.equal(delayText(0),'0 s');
    assert.equal(delayText(60),'+1 min');
    assert.equal(delayText(-90),'−1 min 30 s');
    assert.equal(delayText(61.5),'+1 min 1,5 s');
    assert.equal(delayText(61.5,'en'),'+1 min 1.5 s');
    assert.equal(new Set([null,-1,0,60,300].map(delayColor)).size,5);
});

test('delay filters match exactly one interval and exclude vehicles without a positive delay',()=>{
    const seconds=[null,undefined,-90,0,1,59,60,179,180,299,300,599,600,3600];
    for(const [first,last] of [[1,59],[60,179],[180,299],[300,599],[600,3600]]){
        const selected=delayBand(first);
        assert.deepEqual(seconds.filter(s=>delayBand(s)===selected),[first,last]);
    }
});

test('vehicle borders change at 1, 3, 5 and 10 minutes and clear on time or missing data',()=>{
    const el={style:{},classList:{toggle(name,on){el[name]=on;}}};
    function border(seconds){
        setVehicleDelay(el,seconds);
        assert.equal(el.delayed,seconds>0);
        return el.style.borderColor;
    }
    const colors=[1,60,180,300,600].map(border);
    assert.equal(new Set(colors).size,5);
    assert.deepEqual([59,179,299,599,3600].map(border),colors);
    for(const seconds of [0,null,undefined,-90])assert.equal(border(seconds),'');
});

test('playback uses reports and never moves backwards for a missing report',()=>{
    const times=timeline([{dep:1,actual:10},{dep:5,actual:null},{dep:15,actual:20}]);
    assert.deepEqual(times,[10,10,20]);
    assert.deepEqual(progressAt(times,15),{index:1,fraction:0.5});
    assert.deepEqual(progressAt(times,20),{index:2,fraction:0});
    assert.deepEqual(progressAt([1],1),{index:0,fraction:0});
});
