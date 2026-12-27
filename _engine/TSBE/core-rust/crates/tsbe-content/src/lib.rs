//! `tsbe-content` — Serde schema validation & cross-reference checker for
//! TSBE story/campaign packs (validates all 94 Stories of Empires events across
//! Alexander, Napoleon, and Muhammad Ali plus all 56 endings).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

pub const VALID_STAT_KEYS: [&str; 5] = ["smart", "looks", "happiness", "sadness", "fitness"];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Place {
    pub name: String,
    pub lat: f64,
    pub lng: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ResourceEffect {
    pub resource: String,
    pub amount: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EventOption {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub outcome: String,
    #[serde(default)]
    pub effects: Vec<ResourceEffect>,
    #[serde(default)]
    pub stats: HashMap<String, i32>,
    #[serde(default)]
    pub ending: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StoryEvent {
    pub id: String,
    pub year: i32,
    pub season: u8,
    pub place: Place,
    pub title: String,
    pub summary: String,
    #[serde(default)]
    pub why: String,
    #[serde(default)]
    pub choice: Option<serde_json::Value>,
    #[serde(default)]
    pub people: Vec<String>,
    #[serde(default)]
    pub war: Option<serde_json::Value>,
    #[serde(default)]
    pub source: Option<serde_json::Value>,
    #[serde(default)]
    pub verified: bool,
    #[serde(default)]
    pub options: Vec<EventOption>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StatRequirement {
    pub key: String,
    pub min: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct EndingRequirements {
    #[serde(default)]
    pub stats: Vec<StatRequirement>,
    #[serde(default)]
    pub flags: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StoryEnding {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub text: String,
    #[serde(rename = "eventId")]
    pub event_id: String,
    #[serde(default)]
    pub requires: Option<EndingRequirements>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StoryPack {
    pub codename: String,
    pub character: serde_json::Value,
    pub span: serde_json::Value,
    #[serde(default)]
    pub note: String,
    #[serde(rename = "fateNodes", default)]
    pub fate_nodes: Vec<String>,
    #[serde(default)]
    pub sources: Vec<serde_json::Value>,
    pub events: Vec<StoryEvent>,
    #[serde(default)]
    pub mechanics: String,
    pub endings: Vec<StoryEnding>,
    #[serde(rename = "endingPolicy", default)]
    pub ending_policy: String,
    #[serde(rename = "canonEnding")]
    pub canon_ending: StoryEnding,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub story: String,
    pub path: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ContentValidationReport {
    pub ok: bool,
    pub stories_checked: usize,
    pub total_events: usize,
    pub total_endings: usize,
    pub total_fate_nodes: usize,
    pub issues: Vec<ValidationIssue>,
}

/// Validates one parsed `StoryPack` for schema invariants & referential integrity.
pub fn validate_story_pack(pack: &StoryPack) -> Vec<ValidationIssue> {
    let mut issues = Vec::new();
    let story = pack.codename.clone();

    if pack.events.is_empty() {
        issues.push(ValidationIssue {
            story: story.clone(),
            path: "events".into(),
            message: "story must define at least one event".into(),
        });
    }

    let mut event_ids = HashSet::new();
    let mut prev_year: Option<i32> = None;

    for (idx, ev) in pack.events.iter().enumerate() {
        if ev.id.trim().is_empty() {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("events[{idx}].id"),
                message: "event id must not be empty".into(),
            });
        } else if !event_ids.insert(ev.id.clone()) {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("events[{idx}].id"),
                message: format!("duplicate event id '{}'", ev.id),
            });
        }
        if ev.season > 3 {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("events[{}].season", ev.id),
                message: format!("season {} out of 0..=3 range", ev.season),
            });
        }
        if ev.place.lat < -90.0 || ev.place.lat > 90.0 || ev.place.lng < -180.0 || ev.place.lng > 180.0 {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("events[{}].place", ev.id),
                message: "invalid geographic coordinates".into(),
            });
        }
        if ev.title.trim().is_empty() || ev.summary.trim().is_empty() {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("events[{}]", ev.id),
                message: "event title and summary are mandatory".into(),
            });
        }
        if let Some(py) = prev_year {
            if ev.year < py {
                issues.push(ValidationIssue {
                    story: story.clone(),
                    path: format!("events[{}].year", ev.id),
                    message: format!("chronology regression: {} < {}", ev.year, py),
                });
            }
        }
        prev_year = Some(ev.year);

        for opt in &ev.options {
            for stat_key in opt.stats.keys() {
                if !VALID_STAT_KEYS.contains(&stat_key.as_str()) {
                    issues.push(ValidationIssue {
                        story: story.clone(),
                        path: format!("events[{}].options[{}].stats", ev.id, opt.id),
                        message: format!("unknown stat key '{stat_key}'"),
                    });
                }
            }
        }
    }

    // Cross-reference fate nodes
    for fn_id in &pack.fate_nodes {
        if !event_ids.contains(fn_id) {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("fateNodes[{fn_id}]"),
                message: format!("fateNode '{fn_id}' references missing event"),
            });
        }
    }

    // Cross-reference endings & stat gates
    let mut ending_ids = HashSet::new();
    for end in &pack.endings {
        if !ending_ids.insert(end.id.clone()) {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("endings[{}]", end.id),
                message: format!("duplicate ending id '{}'", end.id),
            });
        }
        if !event_ids.contains(&end.event_id) {
            issues.push(ValidationIssue {
                story: story.clone(),
                path: format!("endings[{}].eventId", end.id),
                message: format!("ending '{}' points to missing event '{}'", end.id, end.event_id),
            });
        }
        if let Some(req) = &end.requires {
            for st in &req.stats {
                if !VALID_STAT_KEYS.contains(&st.key.as_str()) {
                    issues.push(ValidationIssue {
                        story: story.clone(),
                        path: format!("endings[{}].requires.stats", end.id),
                        message: format!("unknown required stat '{}'", st.key),
                    });
                }
            }
        }
    }

    // Cross-reference event option -> ending links
    for ev in &pack.events {
        for opt in &ev.options {
            if let Some(ref eid) = opt.ending {
                if !ending_ids.contains(eid) && eid != &pack.canon_ending.id {
                    issues.push(ValidationIssue {
                        story: story.clone(),
                        path: format!("events[{}].options[{}].ending", ev.id, opt.id),
                        message: format!("option references missing ending '{eid}'"),
                    });
                }
            }
        }
    }

    // Cross-reference canonEnding
    if !event_ids.contains(&pack.canon_ending.event_id) {
        issues.push(ValidationIssue {
            story: story.clone(),
            path: "canonEnding.eventId".into(),
            message: format!("canonEnding references missing event '{}'", pack.canon_ending.event_id),
        });
    }

    issues
}

/// Loads and validates a list of story JSON files (e.g. `alexander.json`, `napoleon.json`, `muhammad_ali.json`).
pub fn validate_story_files<P: AsRef<Path>>(paths: &[P]) -> Result<ContentValidationReport, String> {
    let mut issues = Vec::new();
    let mut total_events = 0usize;
    let mut total_endings = 0usize;
    let mut total_fate_nodes = 0usize;

    for path in paths {
        let raw = fs::read_to_string(path.as_ref())
            .map_err(|e| format!("failed to read {}: {e}", path.as_ref().display()))?;
        let pack: StoryPack = serde_json::from_str(&raw)
            .map_err(|e| format!("serde schema error in {}: {e}", path.as_ref().display()))?;
        total_events += pack.events.len();
        total_endings += pack.endings.len() + 1; // alt endings + canonEnding
        total_fate_nodes += pack.fate_nodes.len();
        issues.extend(validate_story_pack(&pack));
    }

    Ok(ContentValidationReport {
        ok: issues.is_empty(),
        stories_checked: paths.len(),
        total_events,
        total_endings,
        total_fate_nodes,
        issues,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_all_94_stories_of_empires_events() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../data/stories");
        let files = [
            base.join("alexander.json"),
            base.join("napoleon.json"),
            base.join("muhammad_ali.json"),
        ];
        let report = validate_story_files(&files).expect("all 3 story JSONs parse cleanly");
        assert!(report.ok, "validation issues: {:?}", report.issues);
        assert_eq!(report.stories_checked, 3);
        assert_eq!(report.total_events, 94);
        assert_eq!(report.total_endings, 56);
    }
}
