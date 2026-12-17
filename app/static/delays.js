'use strict';

const delayBands=[
    {until:60,label:'<1',color:'#ffad20'},
    {until:180,label:'1–3',color:'#ff7800'},
    {until:300,label:'3–5',color:'#fa4815'},
    {until:600,label:'5–10',color:'#e21124'},
    {until:Infinity,label:'10+',color:'#990024'}
];

function delayBand(seconds){
    return seconds>0 ? delayBands.find(b=>seconds<b.until) : null;
}

function setVehicleDelay(el,seconds){
    const band=delayBand(seconds);
    el.classList.toggle('delayed',!!band);
    el.style.borderColor=band?band.color:'';
}

function delayText(seconds,locale=typeof document==='undefined'?'sv':document.documentElement.lang){
    if(seconds==null)return '–';
    const value=Math.abs(seconds);
    const rest=value%60;
    const minutes=Math.floor(value/60);
    const sign=seconds>0?'+':seconds<0?'−':'';
    const parts=[];
    if(minutes)parts.push(minutes+' min');
    if(rest || !minutes)parts.push(rest.toLocaleString(locale)+' s');
    return sign+parts.join(' ');
}

if(typeof module!=='undefined')module.exports={delayText,delayBand,setVehicleDelay};
