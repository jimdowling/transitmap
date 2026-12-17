use prost::Message;
use pyo3::{exceptions::PyValueError, prelude::*};
use serde_json::{json, Value};
use std::collections::HashMap;

mod feed {
    include!(concat!(env!("OUT_DIR"), "/transit_realtime.rs"));
}
use feed::trip_descriptor::ScheduleRelationship as Trip;
use feed::trip_update::stop_time_update::ScheduleRelationship as Stop;
use feed::{FeedMessage, TripUpdate};

const POSITION_TTL: u64 = 300;
const TRIP_TTL: u64 = 420;

#[derive(Default)]
#[pyclass]
struct Engine {
    positions: HashMap<String, Value>,
    updates: HashMap<(String, String), TripUpdate>,
    #[pyo3(get)]
    position_time: u64,
    #[pyo3(get)]
    update_time: u64,
}

fn fresh(ts: u64, now: u64, ttl: u64) -> bool {
    ts > 0 && ts <= now + 30 && now.saturating_sub(ts) < ttl
}

fn canceled(t: &TripUpdate) -> bool {
    matches!(
        t.trip.schedule_relationship(),
        Trip::Canceled | Trip::Deleted
    )
}

impl Engine {
    fn lookup(&self, trip: &str, date: &str, now: u64) -> Option<&TripUpdate> {
        self.updates
            .get(&(trip.into(), date.into()))
            .or_else(|| self.updates.get(&(trip.into(), String::new())))
            .filter(|t| fresh(t.timestamp.unwrap_or(self.update_time), now, TRIP_TTL))
    }
}

#[pymethods]
impl Engine {
    #[new]
    fn new() -> Self {
        Self::default()
    }

    /// Accept complete Trafiklab snapshots only. All timestamps are Unix seconds.
    fn ingest(&mut self, kind: &str, data: &[u8], now: u64) -> PyResult<()> {
        let msg =
            FeedMessage::decode(data).map_err(|_| PyValueError::new_err("Invalid GTFS-RT"))?;
        let ts = msg.header.timestamp();
        if msg.header.incrementality() != feed::feed_header::Incrementality::FullDataset {
            return Err(PyValueError::new_err("Expected a complete feed"));
        }
        match kind {
            "positions" => {
                if ts <= self.position_time || !fresh(ts, now, POSITION_TTL) {
                    return Ok(());
                }
                let mut next = HashMap::new();
                for entity in msg.entity {
                    let Some(v) = entity.vehicle else { continue };
                    let Some(pos) = v.position else { continue };
                    let seen = v.timestamp.unwrap_or(ts);
                    if !fresh(seen, now, POSITION_TTL)
                        || !(0.0..=90.0).contains(&pos.latitude)
                        || !(0.0..=180.0).contains(&pos.longitude)
                    {
                        continue;
                    }
                    let id = v.vehicle.and_then(|v| v.id).unwrap_or(entity.id);
                    let trip = v.trip.unwrap_or_default();
                    let row = json!({
                        "id": id, "trip": trip.trip_id(), "date": trip.start_date(),
                        "lat": pos.latitude, "lon": pos.longitude, "seen": seen
                    });
                    let old = next.get(&id).or_else(|| self.positions.get(&id));
                    next.insert(
                        id,
                        old.filter(|p| p["seen"].as_u64().unwrap_or(0) > seen)
                            .cloned()
                            .unwrap_or(row),
                    );
                }
                self.positions = next;
                self.position_time = ts;
            }
            "updates" => {
                if ts <= self.update_time || !fresh(ts, now, TRIP_TTL) {
                    return Ok(());
                }
                let mut next = HashMap::new();
                for entity in msg.entity {
                    let Some(mut t) = entity.trip_update else {
                        continue;
                    };
                    if t.trip.trip_id().is_empty() {
                        continue;
                    }
                    let key = (
                        t.trip.trip_id().to_string(),
                        t.trip.start_date().to_string(),
                    );
                    let seen = t.timestamp.unwrap_or(ts);
                    if !fresh(seen, now, TRIP_TTL) {
                        continue;
                    }
                    t.timestamp = Some(seen);
                    if let Some(old) = self.updates.get(&key).filter(|old| old.timestamp() > seen) {
                        t = old.clone();
                    }
                    next.insert(key, t);
                }
                self.updates = next;
                self.update_time = ts;
            }
            _ => return Err(PyValueError::new_err("Unknown feed")),
        }
        Ok(())
    }

    fn vehicles(&self, now: u64) -> String {
        let rows: Vec<_> = self
            .positions
            .values()
            .filter(|v| {
                fresh(v["seen"].as_u64().unwrap_or(0), now, POSITION_TTL)
                    && !self
                        .lookup(
                            v["trip"].as_str().unwrap_or_default(),
                            v["date"].as_str().unwrap_or_default(),
                            now,
                        )
                        .is_some_and(canceled)
            })
            .collect();
        json!(rows).to_string()
    }

    /// Delay in seconds at the next predicted departure, after resolving the GPS service date.
    fn next_delay(&self, trip: &str, date: &str, now: u64) -> Option<i32> {
        let update = self.lookup(trip, date, now)?;
        if canceled(update) {
            return None;
        }
        for stop in &update.stop_time_update {
            if stop.schedule_relationship() != Stop::Scheduled {
                continue;
            }
            let Some(event) = stop.departure.as_ref().or(stop.arrival.as_ref()) else {
                continue;
            };
            if event.time.is_some_and(|time| time >= now as i64) {
                return event.delay.or(update.delay);
            }
        }
        update.delay
    }

    // SL marks reported stop events with explicit zero uncertainty. An absent
    // uncertainty is a prediction even if the predicted time has passed.
    fn reported_departures(&self) -> Vec<(String, String, u32, i64)> {
        let mut rows = Vec::new();
        for ((trip, date), update) in &self.updates {
            if canceled(update) || date.is_empty() {
                continue;
            }
            for stop in &update.stop_time_update {
                if stop.schedule_relationship() != Stop::Scheduled {
                    continue;
                }
                if let (Some(seq), Some(event)) = (stop.stop_sequence, &stop.departure) {
                    if let (Some(time), Some(0)) = (event.time, event.uncertainty) {
                        if time > 0 && time <= self.update_time as i64 {
                            rows.push((date.clone(), trip.clone(), seq, time));
                        }
                    }
                }
            }
        }
        rows
    }

    /// Return boardability and predicted departure. None means no prediction.
    fn departure(
        &self,
        trip: &str,
        date: &str,
        seq: u32,
        stop: &str,
        scheduled: i64,
        now: u64,
    ) -> (bool, Option<i64>) {
        self.prediction(trip, date, seq, stop, (scheduled, None), now)
    }

    /// Use the arrival event if available, otherwise preserve the scheduled dwell time.
    fn arrival(
        &self,
        trip: &str,
        date: &str,
        seq: u32,
        stop: &str,
        schedule: (i64, i64),
        now: u64,
    ) -> (bool, Option<i64>) {
        let (arrival, departure) = schedule;
        self.prediction(trip, date, seq, stop, (departure, Some(arrival)), now)
    }
}

impl Engine {
    fn prediction(
        &self,
        trip: &str,
        date: &str,
        seq: u32,
        stop: &str,
        (departure, arrival): (i64, Option<i64>),
        now: u64,
    ) -> (bool, Option<i64>) {
        let scheduled = arrival.unwrap_or(departure);
        let Some(t) = self.lookup(trip, date, now) else {
            return (true, None);
        };
        if canceled(t) {
            return (false, None);
        }
        let mut delay = t.delay;
        for u in &t.stop_time_update {
            let exact = match u.stop_sequence {
                Some(n) if n > seq => break,
                Some(n) => n == seq,
                None => {
                    u.stop_id() == stop
                        && t.stop_time_update
                            .iter()
                            .filter(|x| x.stop_id() == stop)
                            .count()
                            == 1
                }
            };
            if u.stop_sequence.is_none() && !exact {
                continue;
            }
            match u.schedule_relationship() {
                Stop::Skipped if exact => return (false, None),
                Stop::Skipped => continue,
                Stop::NoData if exact => return (true, None),
                Stop::NoData => {
                    delay = None;
                    continue;
                }
                _ => {}
            }
            if exact {
                if let (Some(scheduled_arrival), Some(event)) = (arrival, &u.arrival) {
                    if let Some(at) = event
                        .time
                        .or_else(|| event.delay.map(|d| scheduled_arrival + i64::from(d)))
                    {
                        return (true, Some(at));
                    }
                }
                if let Some(at) = u.departure.as_ref().and_then(|e| e.time) {
                    return (true, Some(at - (departure - scheduled)));
                }
            }
            delay = u
                .departure
                .as_ref()
                .or(u.arrival.as_ref())
                .and_then(|e| e.delay);
            if exact {
                break;
            }
        }
        (true, delay.map(|d| scheduled + i64::from(d)))
    }
}

#[pymodule]
fn event_engine(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<Engine>()
}

#[cfg(test)]
mod tests {
    use super::*;
    use feed::trip_update::{StopTimeEvent, StopTimeUpdate};
    #[test]
    fn sparse_updates_and_expiry() {
        let mut e = Engine::new();
        let mut t = TripUpdate::default();
        t.trip.trip_id = Some("abc".into());
        t.trip.start_date = Some("20261215".into());
        t.stop_time_update = vec![
            StopTimeUpdate {
                stop_sequence: Some(2),
                departure: Some(StopTimeEvent {
                    delay: Some(50),
                    ..Default::default()
                }),
                ..Default::default()
            },
            StopTimeUpdate {
                stop_sequence: Some(8),
                schedule_relationship: Some(Stop::Skipped as i32),
                ..Default::default()
            },
            StopTimeUpdate {
                stop_sequence: Some(13),
                arrival: Some(StopTimeEvent {
                    time: Some(1120),
                    ..Default::default()
                }),
                departure: Some(StopTimeEvent {
                    time: Some(1200),
                    ..Default::default()
                }),
                ..Default::default()
            },
            StopTimeUpdate {
                stop_sequence: Some(19),
                schedule_relationship: Some(Stop::NoData as i32),
                ..Default::default()
            },
        ];
        let mut msg = FeedMessage::default();
        msg.header.timestamp = Some(900);
        msg.entity.push(feed::FeedEntity {
            trip_update: Some(t),
            ..Default::default()
        });
        e.ingest("updates", &msg.encode_to_vec(), 901).unwrap();
        let check = |seq| e.departure("abc", "20261215", seq, "s", 1000, 901);
        assert_eq!(check(7), (true, Some(1050)));
        assert_eq!(check(8), (false, None));
        assert_eq!(check(13), (true, Some(1200)));
        let arrive = |seq| e.arrival("abc", "20261215", seq, "s", (970, 1000), 901);
        assert_eq!(arrive(7), (true, Some(1020)));
        assert_eq!(arrive(8), (false, None));
        assert_eq!(arrive(13), (true, Some(1120)));
        assert_eq!(arrive(19), (true, None));
        assert_eq!(check(19), (true, None));
        assert_eq!(
            e.departure("abc", "20261216", 8, "s", 1000, 901),
            (true, None)
        );
        assert_eq!(
            e.departure("abc", "20261215", 8, "s", 1000, 1400),
            (true, None)
        );
        msg.header.timestamp = Some(902);
        msg.entity[0]
            .trip_update
            .as_mut()
            .unwrap()
            .trip
            .schedule_relationship = Some(Trip::Canceled as i32);
        e.ingest("updates", &msg.encode_to_vec(), 902).unwrap();
        assert_eq!(
            e.departure("abc", "20261215", 2, "s", 1000, 902),
            (false, None)
        );
    }
}
