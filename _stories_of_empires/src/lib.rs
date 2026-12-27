//! Stories of Empires — game-specific profiles & campaign configuration
//! consuming the generic TSBE engine libraries (`tsbe-content`, `tsbe-sim`).

use std::collections::BTreeMap;
use std::path::Path;

use tsbe_content::{validate_story_files, ContentValidationReport};
use tsbe_sim::StoryBaselineProfile;

/// Stories of Empires historical character starting profiles (owned by the game,
/// never hardcoded inside `_engine/TSBE/`).
pub fn historical_profiles() -> BTreeMap<String, StoryBaselineProfile> {
    let mut map = BTreeMap::new();
    map.insert(
        "alexander".to_string(),
        StoryBaselineProfile { smart: 78, looks: 84, happiness: 62, sadness: 20, fitness: 92 },
    );
    map.insert(
        "napoleon".to_string(),
        StoryBaselineProfile { smart: 94, looks: 48, happiness: 48, sadness: 32, fitness: 70 },
    );
    map.insert(
        "muhammad_ali".to_string(),
        StoryBaselineProfile { smart: 82, looks: 56, happiness: 44, sadness: 38, fitness: 74 },
    );
    map
}

pub fn profile_for(character: &str) -> StoryBaselineProfile {
    let table = historical_profiles();
    StoryBaselineProfile::from_table(&table, character)
}

/// Validates all 3 Stories of Empires campaign packs via `tsbe-content`.
pub fn validate_all_campaigns(stories_dir: &Path) -> Result<ContentValidationReport, String> {
    let files = [
        stories_dir.join("alexander.json"),
        stories_dir.join("napoleon.json"),
        stories_dir.join("muhammad_ali.json"),
    ];
    validate_story_files(&files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_all_94_stories_of_empires_events_via_tsbe_content() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../data/stories");
        let report = validate_all_campaigns(&base).expect("all 3 story JSONs parse cleanly");
        assert!(report.ok, "validation issues: {:?}", report.issues);
        assert_eq!(report.stories_checked, 3);
        assert_eq!(report.total_events, 94);
        assert_eq!(report.total_endings, 56);
    }

    #[test]
    fn historical_starting_profiles_live_in_game_crate() {
        let atg = profile_for("alexander");
        let nap = profile_for("napoleon");
        let mah = profile_for("muhammad_ali");
        let unknown = profile_for("unknown_ruler");
        assert_eq!(atg.fitness, 92);
        assert_eq!(nap.smart, 94);
        assert_eq!(mah.smart, 82);
        assert_eq!(unknown, StoryBaselineProfile::neutral());
    }
}
