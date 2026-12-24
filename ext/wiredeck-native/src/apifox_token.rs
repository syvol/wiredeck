//! A per-user credential shared by Wiredeck projects, outside the workspace
//! and settings DB. A session pins one identity from project lookup to import.
use crate::{apifox, i18n::tr, spawn_io};
use keyring::{Entry, Error};
use nsh_core::prelude::*;
use std::sync::{Arc, Mutex};

const SERVICE: &str = "dev.wiredeck.app.apifox";
const ACCOUNT: &str = "personal-access-token";

// Serialize keychain operations, including changes made from another window.
// In headless tests the same in-memory entry lives across dialog instances.
static STORE: Mutex<Option<Entry>> = Mutex::new(None);

fn unavailable() -> String {
    tr(
        "无法访问系统凭据库，请检查是否已解锁或授权。",
        "Cannot access the system credential store. Check that it is unlocked and access is allowed.",
    ).to_owned()
}

async fn with_entry<T: Send + 'static>(
    action: impl FnOnce(&Entry) -> keyring::Result<T> + Send + 'static,
) -> Result<T, String> {
    crate::engine::runtime_handle()
        .spawn_blocking(move || {
            let mock = STORE.lock().map_err(|_| unavailable())?;
            let real;
            let entry = match mock.as_ref() {
                Some(entry) => entry,
                None => {
                    real = Entry::new(SERVICE, ACCOUNT).map_err(|_| unavailable())?;
                    &real
                }
            };
            // Native error payloads can include the credential's bytes.
            action(entry).map_err(|_| unavailable())
        })
        .await
        .map_err(|_| unavailable())?
}

/// The token stays in Rust, including when connecting with a saved credential.
#[class]
pub struct ApifoxSession {
    token: Arc<str>,
}

impl ApifoxSession {
    pub fn new(token: &str) -> Result<Self, String> {
        let token = token.trim();
        if token.is_empty() || !token.bytes().all(|c| c.is_ascii_graphic()) {
            return Err(tr(
                "请填写有效的 Apifox 访问令牌",
                "Enter a valid Apifox access token",
            )
            .into());
        }
        Ok(Self {
            token: token.into(),
        })
    }

    pub async fn saved() -> Result<Option<Self>, String> {
        let token = with_entry(|entry| match entry.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(Error::NoEntry) => Ok(None),
            Err(err) => Err(err),
        })
        .await?;
        token.as_deref().map(Self::new).transpose()
    }

    pub async fn delete() -> Result<(), String> {
        with_entry(|entry| match entry.delete_credential() {
            Err(Error::NoEntry) => Ok(()),
            result => result,
        })
        .await
    }
}

#[class]
impl ApifoxSession {
    /// Persist this credential only after the user opts in.
    pub fn save(&self) -> Result<Later<()>, JsError> {
        let token = self.token.clone();
        Ok(Later::new(async move {
            with_entry(move |entry| entry.set_password(&token))
                .await
                .map_err(JsError::Error)
        }))
    }

    /// Read Apifox destinations or submit the reviewed import without request history.
    pub fn request(
        &self,
        resource: String,
        project_id: String,
        branch_id: String,
        payload: Option<String>,
    ) -> Result<Later<String>, JsError> {
        let token = self.token.clone();
        Ok(spawn_io(async move {
            apifox::request(&token, &resource, &project_id, &branch_id, payload).await
        }))
    }
}

pub struct ApifoxFake;

impl nsh_core::fake::Fake for ApifoxFake {
    fn install(&self) {
        *STORE.lock().unwrap() = Some(Entry::new_with_credential(Box::<
            keyring::mock::MockCredential,
        >::default()));
    }

    fn call(&self, method: &str, _: &[nsh_core::JsonValue]) -> Result<nsh_core::JsonValue, String> {
        let store = STORE.lock().unwrap();
        let entry = store.as_ref().ok_or("Apifox fake is not installed")?;
        match method {
            "failNext" => {
                let mock = entry
                    .get_credential()
                    .downcast_ref::<keyring::mock::MockCredential>()
                    .unwrap();
                mock.set_error(Error::BadEncoding(b"private-test-value".to_vec()));
            }
            _ => return Err(format!("Unknown Apifox fake method: {method}")),
        }
        Ok(nsh_core::JsonValue::Null)
    }
}

pub fn headless() -> bool {
    STORE.lock().unwrap().is_some()
}
