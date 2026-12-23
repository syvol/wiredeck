//! Native Rust i18n helper synchronized with `GlobalSettings.language`.
//! Defaults to `"zh-CN"` (`false`) to preserve all existing Chinese copy and tests verbatim.

use std::sync::atomic::{AtomicBool, Ordering};

static IS_ENGLISH: AtomicBool = AtomicBool::new(false);

#[cfg(test)]
thread_local! {
    static TEST_LANG_OVERRIDE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

/// Updates the process-wide native language flag from persisted `GlobalSettings.language`.
pub fn set_language(lang: &str) {
    let en = lang.trim().to_ascii_lowercase().starts_with("en");
    IS_ENGLISH.store(en, Ordering::Relaxed);
}

/// Returns `true` when English (`en*`) is active for native messages and exports.
pub fn is_english() -> bool {
    #[cfg(test)]
    if let Some(override_en) = TEST_LANG_OVERRIDE.with(|c| c.get()) {
        return override_en;
    }
    IS_ENGLISH.load(Ordering::Relaxed)
}

/// Selects Chinese or English string based on the active native language.
pub fn tr<'a>(zh: &'a str, en: &'a str) -> &'a str {
    if is_english() { en } else { zh }
}

/// Runs `f` with a thread-local language override so unit tests stay isolated across parallel threads.
#[cfg(test)]
pub fn with_test_language<R>(lang: &str, f: impl FnOnce() -> R) -> R {
    struct Guard(Option<bool>);
    impl Drop for Guard {
        fn drop(&mut self) {
            TEST_LANG_OVERRIDE.with(|c| c.set(self.0));
        }
    }
    let en = lang.trim().to_ascii_lowercase().starts_with("en");
    let prev = TEST_LANG_OVERRIDE.with(|c| c.replace(Some(en)));
    let _guard = Guard(prev);
    f()
}
