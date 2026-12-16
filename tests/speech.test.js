const {test} = require('node:test');
const assert = require('node:assert/strict');
const {SpeechPause} = require('../app/static/speech.js');

test('ignore initial silence and a click, then stop after the final phrase', () => {
    const pause = new SpeechPause();
    let now = 0;
    function listen(level, duration) {
        for (let t = 0; t < duration; t += 20) {
            now += 20;
            if (pause.finished(level, now)) return true;
        }
        return false;
    }
    assert.equal(listen(0, 1000), false);
    assert.equal(listen(0.002, 300), false);
    assert.equal(listen(0.4, 40), false);
    assert.equal(listen(0.002, 1500), false);
    assert.equal(listen(0.03, 600), false);
    assert.equal(listen(0.002, 700), false);
    assert.equal(listen(0.04, 400), false);
    assert.equal(listen(0.002, 1080), false);
    assert.equal(listen(0.002, 20), true);
});

test('quiet speech can trigger an automatic stop', () => {
    const pause = new SpeechPause();
    for(let i=0;i<60;i++) pause.finished(i<10?0.00002:0.00035,i*20);
    assert.equal(pause.finished(0,2300),true);
});
