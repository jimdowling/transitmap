'use strict';

function delayColor(seconds){
    if(seconds==null)return '#95a5ac';
    if(seconds<0)return '#2662be';
    if(seconds<60)return '#007c61';
    return seconds<300?'#d87a09':'#c53036';
}

function timeline(stops){
    // A delayed departure can be later than a subsequent unreported timetable time.
    let previous=0;
    return stops.map(stop=>previous=Math.max(previous,stop.actual??stop.dep));
}

function progressAt(times,stamp){
    const next=times.findIndex(time=>time>stamp);
    if(next===-1)return {index:times.length-1,fraction:0};
    if(!next)return {index:0,fraction:0};
    const index=next-1;
    return {index,fraction:(stamp-times[index])/(times[next]-times[index])};
}

function matchingStation(rows,stop){
    const name=stop.stop_name.trim().toLocaleLowerCase('sv');
    let best=null,limit=600;
    for(const r of rows){
        if(r.stop_name.trim().toLocaleLowerCase('sv')!==name)continue;
        // The archive groups nearby platforms and can use different IDs from live GTFS.
        const meters=Math.hypot((r.lat-stop.lat)*111200,(r.lon-stop.lon)*111200*Math.cos(stop.lat*Math.PI/180));
        if(meters<limit){best=r;limit=meters;}
    }
    return best;
}

function delayShares(counts,locale){
    const total=counts.reduce((sum,n)=>sum+n,0);
    if(!total)return [];
    const format=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:1});
    return counts.map(count=>{
        const share=count/total;
        const label=share>0 && share<0.001?'<'+format.format(0.001):format.format(share);
        return {count,share,label};
    });
}

function delayChart(counts){
    const labels=[t('I tid','On time'),'<1 min','1–3 min','4–5 min','6–9 min','10+ min'];
    const colors=['#00876b','#e6ad23','#fa851c','#ed581b','#d62f36','#931438'];
    const table=node('table','','delay-chart');
    table.setAttribute('aria-label',t('Fördelning av rapporterade avgångar','Distribution of reported departures'));
    const head=table.createTHead().insertRow();
    const title=node('th',t('Försening','Delay'));
    title.colSpan=2;
    head.append(title,node('th',t('Antal','Count')),node('th',t('Andel','Share')));
    const body=table.createTBody();
    delayShares(counts,ui).forEach(({count,share,label},i)=>{
        const row=body.insertRow();
        const name=node('th',labels[i]);
        name.scope='row';
        const track=node('td','','delay-track');
        track.setAttribute('aria-hidden','true');
        const fill=node('i','');
        fill.style.width=share*100+'%';
        fill.style.backgroundColor=colors[i];
        track.append(fill);
        row.append(name,track,node('td',count),node('td',label));
    });
    return table;
}

const trendLimit=36;
function trendGroups(rows,period){
    if(period==='auto'){
        for(const unit of ['day','week','month','year']){
            const result=trendGroups(rows,unit);
            if(result.groups.length<=trendLimit || unit==='year')return result;
        }
    }
    const groups=[];
    for(const r of rows){
        let key=r.day;
        if(period==='year')key=key.slice(0,4);
        if(period==='month')key=key.slice(0,7);
        if(period==='week'){
            const monday=new Date(r.day+'T00:00:00Z');
            monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);
            key=monday.toISOString().slice(0,10);
        }
        if(groups.at(-1)?.key!==key){
            groups.push({key,day:r.day,reported:0,delayed:0,seconds:0,days:0});
        }
        const group=groups.at(-1);
        group.end=r.day;
        group.days++;
        group.reported+=r.reported;
        group.delayed+=r.delayed;
        group.seconds+=r.seconds??0;
    }
    return {period,groups};
}

if(typeof module!=='undefined')module.exports={delayColor,timeline,progressAt,matchingStation,delayShares,trendGroups};
else setupReplay();

function setupReplay(){
    const day=$('day'),route=$('route'),runs=$('runs'),metric=$('metric'),seek=$('seek');
    const list=$('historyRows'),coverage=$('coverage');
    const layer=L.layerGroup();
    const renderer=L.canvas({padding:0.3});
    const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Stockholm'});
    const point=r=>[r.lat,r.lon];
    const stamp=seconds=>new Date(seconds*1000).toLocaleTimeString('sv-SE',{timeZone:'Europe/Stockholm'});
    const at=seconds=>clock(seconds)+(new Date(seconds*1000).toLocaleDateString('sv-SE',{timeZone:'Europe/Stockholm'})>day.value?' +1':'');
    let summary=false,totals=false,token=0,allRoutes=[],stations=[],animation,liveView,selected,targetStop,tripStops=[];
    const liveStops=L.layerGroup().addTo(map);
    let sites=[],siteDay,loadingSites=false;
    async function drawSites(){
        liveStops.clearLayers();
        if(replaying || map.getZoom()<initialZoom || loadingSites)return;
        const date=today();
        if(siteDay!==date){
            loadingSites=true;
            try{
                const result=await request('replay?view=stations');
                sites=result.rows;
                siteDay=date;
            }catch{
                setTimeout(drawSites,30000);
                return;
            }finally{loadingSites=false;}
            if(replaying || map.getZoom()<initialZoom)return;
        }
        const bounds=map.getBounds();
        for(const site of sites){
            if(!bounds.contains(point(site)))continue;
            const marker=L.marker(point(site),{
                icon:L.divIcon({className:'live-stop',iconSize:[30,30]}),
                title:site.stop_name,zIndexOffset:-1500
            }).addTo(liveStops);
            const el=marker.getElement();
            el.setAttribute('aria-label',site.stop_name);
            const open=stopActions(el,site);
            marker.on('click',e=>open(e.originalEvent));
        }
    }
    map.on('moveend',drawSites);
    drawSites();
    function stop(){
        cancelAnimationFrame(animation);
        animation=null;
        $('play').textContent=t('Spela','Play');
    }
    function reset(){
        stop();
        map.closePopup();
        layer.clearLayers();
        list.replaceChildren();
        list.scrollTop=0;
        selected=null;
        stations=[];
        tripStops=[];
        $('filterStops').oninput=null;
        $('totalMetric').onchange=null;
        $('totalPeriod').onchange=$('olderTotals').onclick=$('newerTotals').onclick=null;
        $('trendPages').hidden=true;
        $('play').disabled=seek.disabled=true;
        $('playTime').textContent='';
        seek.value=0;
        coverage.textContent='';
    }
    function fold(hide){
        expand(!hide);
        $('fold').setAttribute('aria-expanded',String(!hide));
    }
    $('fold').onclick=()=>{
        if(window.matchMedia('(max-width:960px),(max-height:520px)').matches)fold(!$('panel').classList.contains('collapsed'));
    };
    function toggle(station=null){
        if(recorder?.state==='recording')return;
        replaying=!replaying;
        ++token;
        ++pending;
        reset();
        $('history').textContent=replaying?'Live':t('Historik','Replay');
        document.body.classList.toggle('replaying',replaying);
        fold(false);
        if(replaying){
            pauseRefresh();
            liveStops.clearLayers();
            liveView=[map.getCenter(),map.getZoom()];
            draw();
            pin.remove();
            stopLayer.remove();
            layer.addTo(map);
            day.max=today();
            if(station){
                day.value=day.max;
                metric.value='median';
                switchView('stops',station);
            }else{
                day.value=day.value||day.max;
                load(true);
            }
        }else{
            layer.remove();
            pin.addTo(map);
            stopLayer.addTo(map);
            map.setView(...liveView,{animate:false});
            if(!$('results').childElementCount){
                message('');
                showSuggestions();
            }
            refresh();
        }
    }
    $('history').onclick=$('live').onclick=()=>toggle();
    map.on('stopHistory',e=>toggle(e.station));
    function openStation(station){
        if(summary && stations.length && (!route.value || matchingStation(stations,station))){
            targetStop=station;
            $('filterStops').value=station.stop_name;
            showStations(false);
            return;
        }
        fold(false);
        switchView('stops',station);
    }
    map.on('historyStop',({station,direct})=>{
        if(!replaying)return;
        if(!summary && !direct){
            const stop=tripStops.find(s=>s.name===station.stop_name);
            if(stop){stop.go();return;}
            // Zoomed out, a tap is always near some stop.
            if(map.getZoom()<13)return;
        }
        openStation(station);
    });
    function fit(rows){
        if(!rows.length)return;
        const panel=$('panel').getBoundingClientRect();
        const beside=innerWidth-panel.right>215;
        map.fitBounds(rows.map(point),{
            paddingTopLeft:[beside?panel.right+25:25,30],
            paddingBottomRight:[25,beside?40:Math.max(30,innerHeight-panel.top+12)],
            maxZoom:15,animate:false
        });
    }
    function routeOptions(){
        const previous=route.value;
        const options=allRoutes.map(r=>new Option(vehicle(r),r.mode+'|'+r.line));
        if(summary && options.length)options.unshift(new Option(t('Alla linjer','All routes'),''));
        route.replaceChildren(...options);
        const defaultRoute=summary?'':'bus|4';
        for(const candidate of [previous,defaultRoute]){
            if(options.some(o=>o.value===candidate)){
                route.value=candidate;
                break;
            }
        }
        route.disabled=!options.length;
    }
    async function load(reloadRoutes=false,selectedRun=false){
        const id=++token;
        reset();
        if(reloadRoutes){
            allRoutes=[];
            route.disabled=true;
        }
        if(!selectedRun)runs.replaceChildren();
        runs.disabled=true;
        if(!summary && !totals && (!day.value || !day.checkValidity())){
            coverage.textContent=t('Välj ett trafikdygn fram till i dag.','Choose a service date up to today.');
            return;
        }
        coverage.textContent=t('Hämtar historik…','Loading history…');
        const query=(view,fields={})=>request('replay?'+new URLSearchParams({...(summary?{}:{day:day.value}),view,...fields}));
        try{
            if(totals){
                const result=await request('history/totals');
                if(id===token)showTotals(result.rows);
                return;
            }
            if(reloadRoutes){
                const result=await query(summary?'station_routes':'routes');
                if(id!==token)return;
                allRoutes=result.routes.sort((a,b)=>a.line.localeCompare(b.line,'sv',{numeric:true})||a.mode.localeCompare(b.mode));
            }
            routeOptions();
            if(!allRoutes.length){
                coverage.textContent=summary?t('Inga avgångar de senaste 24 timmarna.','No departures in the last 24 hours.'):t('Ingen historik för detta trafikdygn.','No history for this service date.');
                return;
            }
            const [mode,line]=route.value.split('|');
            const fields=line?{mode,line}:{};
            if(summary){
                const result=await query('stations',fields);
                if(id!==token)return;
                stations=result.rows;
                showStations();
                return;
            }
            if(!selectedRun){
                const {rows}=await query('trips',fields);
                if(id!==token)return;
                if(!rows.length){
                    coverage.textContent=t('Inga turer för vald linje.','No journeys on this route.');
                    return;
                }
                const best=rows.reduce((a,b)=>b.reported>a.reported?b:a);
                runs.replaceChildren(...rows.map(r=>new Option(
                    at(r.dep)+'  '+r.start+' → '+r.end+'  ·  '+r.reported+'/'+r.stops,r.trip_id
                )));
                runs.value=best.trip_id;
            }
            runs.disabled=false;
            const result=await query('journey',{...fields,trip:runs.value});
            if(id===token)showTripReplay(result.rows);
        }catch(e){
            if(id!==token)return;
            coverage.textContent=e.message;
            const retry=node('button',t('Försök igen','Try again'));
            retry.onclick=()=>load(true);
            list.append(retry);
        }
    }
    function showTotals(daily){
        if(!daily.length){
            coverage.textContent=t('Väntar på första dygnskörningen.','Waiting for the first daily update.');
            return;
        }
        const metric=$('totalMetric');
        const interval=$('totalPeriod');
        const locale=ui==='sv'?'sv-SE':'en-GB';
        const number=new Intl.NumberFormat(locale,{maximumFractionDigits:1});
        const compact=new Intl.NumberFormat(locale,{notation:'compact',maximumFractionDigits:1});
        let anchor=daily.at(-1).day;
        function render(){
            const {groups,period}=trendGroups(daily,interval.value);
            const index=groups.findIndex(r=>r.end>=anchor);
            const end=groups.length-trendLimit*Math.floor((groups.length-1-index)/trendLimit);
            const start=Math.max(0,end-trendLimit);
            const rows=groups.slice(start,end);
            let selected=index-start;
            const label=interval.querySelector('[value="'+period+'"]').textContent;
            coverage.textContent=label+' · '+daily[0].day+' – '+daily.at(-1).day+t(' · Uppdateras dagligen',' · Updated daily');
            $('trendPages').hidden=groups.length<=trendLimit;
            $('trendRange').textContent=(start+1)+'–'+end+' / '+groups.length;
            $('olderTotals').disabled=start===0;
            $('newerTotals').disabled=end===groups.length;
            $('olderTotals').onclick=()=>{anchor=groups[start-1].end;render();};
            $('newerTotals').onclick=()=>{anchor=groups[end].day;render();};
            const minutes=metric.value==='seconds';
            const values=rows.map(r=>minutes?r.seconds/60:r.delayed);
            const max=values.reduce((n,value)=>Math.max(n,value),1);
            const unit=Math.max(1,10**Math.floor(Math.log10(max/4)));
            const step=Math.ceil(max/4/unit)*unit;
            const top=Math.ceil(max/step)*step;
            const chart=node('div','','trend');
            const scale=node('div','','trend-scale');
            const plot=node('div','','trend-plot');
            const detail=node('div','','trend-detail');
            detail.setAttribute('aria-live','polite');
            plot.setAttribute('role','group');
            plot.setAttribute('aria-label',metric.selectedOptions[0].textContent);
            for(let tick=0;tick<=top;tick+=step){
                const label=node('span',compact.format(tick));
                label.style.bottom=100*tick/top+'%';
                scale.append(label);
            }
            const bars=rows.map((r,i)=>{
                const value=r.reported?number.format(values[i])+(minutes?' min':''):'–';
                const range=r.day===r.end?r.day:r.day+' – '+r.end;
                const days=period==='day'?'':r.days+t(' trafikdygn · ',' service days · ');
                const info=days+number.format(r.reported)+t(' rapporterade avgångar',' reported departures');
                const bar=node('button','','day-total');
                bar.title=[range,value,info].join(' · ');
                bar.setAttribute('aria-label',bar.title);
                bar.setAttribute('aria-pressed','false');
                bar.tabIndex=-1;
                const fill=node('i','');
                if(!r.reported)fill.className='unreported';
                fill.style.height=100*values[i]/top+'%';
                fill.append(node('b',value));
                const [year,month,date]=r.key.split('-');
                const tick=date?Number(date)+'/'+Number(month):month?month+'/'+year.slice(2):year;
                bar.append(fill,node('time',tick));
                bar.onclick=bar.onfocus=()=>{
                    bars[selected].tabIndex=-1;
                    bars[selected].setAttribute('aria-pressed','false');
                    selected=i;
                    if(anchor<r.day || anchor>r.end)anchor=r.end;
                    bar.tabIndex=0;
                    bar.setAttribute('aria-pressed','true');
                    detail.replaceChildren(node('time',range),node('strong',value),node('small',info));
                };
                bar.onkeydown=e=>{
                    const next={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:rows.length-1}[e.key];
                    if(next==null)return;
                    e.preventDefault();
                    bars[next]?.focus();
                };
                return bar;
            });
            plot.append(...bars);
            chart.append(scale,plot);
            list.replaceChildren(chart,detail);
            bars[selected].onclick();
        }
        metric.onchange=interval.onchange=render;
        render();
    }
    function switchView(view,station=null){
        summary=view==='stops';
        totals=view==='totals';
        targetStop=station;
        $('routeFilters').hidden=totals;
        $('serviceDay').hidden=summary;
        $('journeyControls').hidden=summary || totals;
        $('stationControls').hidden=!summary;
        $('totalControls').hidden=!totals;
        $('byTrip').setAttribute('aria-pressed',String(!summary && !totals));
        $('byStop').setAttribute('aria-pressed',String(summary));
        $('byTotals').setAttribute('aria-pressed',String(totals));
        $('filterStops').value=station?.stop_name||'';
        if(summary)route.value='';
        load(true);
    }
    $('byTrip').onclick=()=>switchView('trip');
    $('byStop').onclick=()=>switchView('stops');
    $('byTotals').onclick=()=>switchView('totals');
    day.onchange=()=>load(true);
    route.onchange=()=>{if(!targetStop)$('filterStops').value='';load();};
    runs.onchange=()=>load(false,true);
    function item(title,subtitle,value,note,action){
        const btn=node('button','');
        const left=node('span',title),right=node('span',value);
        left.append(node('small',subtitle));
        right.append(node('small',note));
        btn.append(left,right);
        btn.onclick=action;
        list.append(btn);
        return btn;
    }
    function focus(r,label){
        if($('toggle').offsetWidth || innerWidth<=960 || innerHeight<=520)fold(true);
        map.setView(point(r),Math.max(14,map.getZoom()),{animate:false});
        const width=Math.min(340,innerWidth-72);
        // Beside the panel, or below the map switch, which would cover the close button.
        const top=innerWidth<=960 && innerHeight>=640?
            $('switchMap').getBoundingClientRect().bottom-map.getContainer().getBoundingClientRect().top+8:16;
        return L.popup({minWidth:width,maxWidth:width,autoPanPaddingTopLeft:[innerWidth>960?450:12,top]})
            .setLatLng(point(r)).setContent(typeof label==='string'?node('div',label,'replay-tip'):label).openOn(map);
    }
    // All stops at once would hide the map when it is zoomed out.
    const dotScale=compact=>compact?(map.getZoom()<13?0.325:0.65):1;
    map.on('zoomend',()=>layer.eachLayer(l=>{
        if(l.options.compact)l.setRadius(l.options.full*dotScale(true));
    }));
    function dot(r,seconds,action,compact=false){
        const full=seconds==null?8:12;
        return L.circleMarker(point(r),{
            renderer,full,compact,radius:full*dotScale(compact),color:'#fff',weight:compact?0.6:1,
            fillColor:delayColor(seconds),fillOpacity:0.94,bubblingMouseEvents:false
        }).bindTooltip(node('span',r.stop_name+' · '+delayText(seconds))).on('click',action).addTo(layer);
    }
    function showTripReplay(rows){
        if(!rows.length){coverage.textContent=t('Turen saknas.','Journey unavailable.');return;}
        const times=timeline(rows);
        const start=times[0],end=times[times.length-1];
        const count=rows.filter(r=>r.actual!=null).length;
        coverage.textContent=count+'/'+rows.length+t(' rapporterade tider.',' reported times.')+
            (count<rows.length?t(' Övriga enligt tidtabell.',' Other times scheduled.'):'')+
            t(' Beräknad väg mellan hållplatser.',' Estimated path between stops.');
        const badge=node('div',rows[0].line,'marker');
        paintVehicle(badge,rows[0]);
        L.polyline(rows.map(point),{color:badge.style.backgroundColor,weight:4,opacity:0.76,interactive:false}).addTo(layer);
        const buttons=rows.map((r,i)=>{
            const planned=t('Tidtabell ','Scheduled ')+stamp(r.dep);
            const actual=r.actual==null?t('Ej rapporterad','Unreported'):stamp(r.actual)+' · '+delayText(r.delay_seconds);
            const go=()=>{
                stop();
                move(times[i],i);
                const card=node('div','','trip-stop');
                const history=node('button',t('Historiska förseningar','Historical delays'));
                history.onclick=()=>openStation(r);
                card.append(node('div',r.stop_name+'\n'+planned+'\n'+actual,'replay-tip'),history);
                focus(r,card);
            };
            tripStops.push({name:r.stop_name,go});
            dot(r,r.delay_seconds,go);
            return item(r.stop_name,planned,r.actual==null?'–':stamp(r.actual),
                r.actual==null?t('Ej rapporterad','Unreported'):delayText(r.delay_seconds),go);
        });
        const cursor=L.marker(point(rows[0]),{interactive:false,icon:L.divIcon({
            html:badge,className:'replayVehicle',iconSize:[40,26]
        })}).addTo(layer);
        function move(time,chosen){
            const {index,fraction}=progressAt(times,time);
            const a=rows[index],b=rows[index+1]||a;
            cursor.setLatLng([a.lat+(b.lat-a.lat)*fraction,a.lon+(b.lon-a.lon)*fraction]);
            seek.value=time-start;
            $('playTime').textContent=stamp(time);
            const current=buttons[chosen??index];
            if(selected!==current){
                setVehicleDelay(badge,rows[chosen??index].delay_seconds);
                selected?.classList.remove('selected');
                current.classList.add('selected');
                selected=current;
                if(list.clientHeight && list.scrollHeight>list.clientHeight){
                    list.scrollTop+=current.getBoundingClientRect().top-list.getBoundingClientRect().top;
                }
            }
        }
        seek.max=end-start;
        $('play').disabled=seek.disabled=end<=start;
        seek.oninput=()=>{stop();move(start+Number(seek.value));};
        $('play').onclick=()=>{
            if(animation){stop();return;}
            map.closePopup();
            fit(rows);
            const initial=Number(seek.value)>=end-start?0:Number(seek.value);
            const base=performance.now();
            function tick(now){
                const time=Math.min(end,start+initial+(now-base)*0.06);
                move(time);
                if(time<end)animation=requestAnimationFrame(tick);
                else stop();
            }
            $('play').textContent=t('Paus','Pause');
            animation=requestAnimationFrame(tick);
        };
        move(start);
        fit(rows);
    }
    function showStations(recenter=true){
        const key=metric.value;
        const sorted=[...stations].sort((a,b)=>(b[key]??-Infinity)-(a[key]??-Infinity));
        function stationStats(r){
            const body=node('div','');
            body.setAttribute('aria-live','polite');
            const stats=node('div','','station-stats');
            for(const [name,value] of [['Median',r.median],['Max',r.maximum]]){
                const column=node('div','');
                column.append(node('small',name),node('b',delayText(value)));
                stats.append(column);
            }
            body.append(stats,node('small',r.reported+'/'+r.scheduled+t(' avgångar rapporterade',' departures reported')));
            if(r.reported && r.delay_counts){
                body.append(delayChart(r.delay_counts),node('small',t('Tidiga avgångar räknas som i tid.','Early departures count as on time.')));
            }
            if(!r.reported && (r.lines||[r]).every(v=>v.mode==='train')){
                body.append(node('div',t('Inga faktiska avgångstider har rapporterats för pendeltåg här.','No actual departure times have been reported for commuter trains here.'),'no-reports'));
            }
            return body;
        }
        async function stationInfo(r){
            const card=node('div','','station-summary');
            const filter=node('label','','station-line');
            const lines=node('select','');
            lines.setAttribute('aria-label',t('Linje vid hållplatsen','Route at this stop'));
            lines.add(new Option(route.selectedOptions[0].textContent,route.value));
            lines.disabled=true;
            filter.append(node('small',t('Senaste 24 timmarna','Last 24 hours')),lines);
            card.append(node('strong',r.stop_name),filter,stationStats(r));
            const popup=focus(r,card);
            try{
                const query=new URLSearchParams({view:'stations',stop_name:r.stop_name});
                const {rows}=await request('replay?'+query);
                if(!popup.isOpen())return;
                const site=matchingStation(rows,r);
                if(!site?.lines?.length)throw new Error(t('Inga linjer hittades.','No routes found.'));
                const choices=site.lines.sort((a,b)=>vehicle(a).localeCompare(vehicle(b),ui,{numeric:true}));
                lines.replaceChildren(new Option(t('Alla linjer','All routes'),''),
                    ...choices.map(v=>new Option(vehicle(v),v.mode+'|'+v.line)));
                lines.value=route.value;
                if(lines.selectedIndex<0)lines.selectedIndex=0;
                lines.disabled=false;
                lines.onchange=()=>{
                    card.lastChild.replaceWith(stationStats(choices[lines.selectedIndex-1]||site));
                    popup.update();
                };
                lines.onchange();
            }catch(error){
                if(!popup.isOpen())return;
                card.append(node('small',error.message));
                popup.update();
            }
        }
        function renderList(center=true){
            map.closePopup();
            layer.clearLayers();
            list.replaceChildren();
            list.scrollTop=0;
            const query=$('filterStops').value.toLocaleLowerCase('sv').trim();
            const exact=targetStop && matchingStation(sorted,targetStop);
            const hits=targetStop?[exact].filter(Boolean):sorted.filter(r=>r.stop_name.toLocaleLowerCase('sv').includes(query));
            const count=hits.reduce((n,r)=>n+r.reported,0);
            const total=hits.reduce((n,r)=>n+r.scheduled,0);
            coverage.textContent=hits.length?count+' / '+total+t(' avgångar rapporterade · Minus betyder tidig avgång.',' departures reported · Negative means early.'):'';
            // Keep the other stops on the map, so that the next one is a tap away.
            if(targetStop)for(const r of [...sorted].reverse()){
                if(r!==exact)dot(r,r[key],()=>openStation(r),true);
            }
            for(const r of [...hits].reverse())dot(r,r[key],()=>stationInfo(r),hits.length>250);
            let offset=0;
            function more(){
                for(const r of hits.slice(offset,offset+60)){
                    const median='Median '+delayText(r.median),max='Max '+delayText(r.maximum);
                    const btn=item(r.stop_name,r.reported+'/'+r.scheduled+t(' rapporterade',' reported'),
                        key==='median'?median:max,key==='median'?max:median,()=>stationInfo(r));
                    const mark=node('i','','delay-dot');
                    mark.style.background=delayColor(r[key]);
                    btn.firstChild.prepend(mark);
                }
                offset+=60;
                if(offset<hits.length){
                    const next=node('button',t('Visa fler','Show more'));
                    next.onclick=()=>{next.remove();more();};
                    list.append(next);
                }
            }
            more();
            if(exact){
                list.firstChild.classList.add('selected');
                stationInfo(exact);
                return;
            }
            if(targetStop){
                fold(false);
                list.textContent=t('Inga avgångar i historiken för ','No departures recorded for ')+targetStop.stop_name+'.';
                return;
            }
            if(!hits.length)list.textContent=t('Inga hållplatser hittades.','No stops found.');
            if(!center)return;
            if(route.value || query)fit(hits);
            else fit([{lat:59.303,lon:17.99},{lat:59.36,lon:18.14}]);
        }
        $('filterStops').oninput=()=>{targetStop=null;renderList();};
        renderList(recenter);
    }
    metric.onchange=()=>{if(stations.length)showStations(false);};
}
