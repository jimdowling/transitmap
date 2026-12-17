'use strict';

class SpeechPause {
    constructor() {
        this.floor = Infinity;
        this.previous = 0;
        this.voiced = 0;
        this.lastVoice = 0;
    }

    finished(rms, now) {
        const elapsed = Math.min(60, now - this.previous);
        this.previous = now;
        // Ignore the initial all-zero buffers while the microphone opens.
        if (rms > 0) this.floor = Math.min(this.floor, rms);
        const threshold = Math.max(0.00015, Math.min(0.012, this.floor * 3));
        if (rms > threshold) {
            this.voiced += elapsed;
            this.lastVoice = now;
        }
        if (this.voiced < 100 && now - this.lastVoice > 250) this.voiced = 0;
        return this.voiced >= 100 && now - this.lastVoice >= 1100;
    }
}

if (typeof module !== 'undefined') module.exports = {SpeechPause};
