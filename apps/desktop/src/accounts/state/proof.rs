//! Proves to the backend that a Minecraft account is the caller's, with what Mojang signs. The
//! account's token and its certificate's private key never leave this computer.

use super::minecraft_auth::*;
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use chrono::{DateTime, Utc};
use ring::signature::{RSA_PKCS1_SHA256, RsaKeyPair};
use rsfx::schema::Uint8Array;
use serde::Deserialize;

rsfx::import!({ MinecraftProof, PlayerCertificate, SignedTextures } from "@amberite/contracts/backend");

/// A proof for one backend, good for a few minutes, and the name it proves.
pub struct Proven {
    pub proof: MinecraftProof,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Certificate {
    key_pair: KeyPair,
    public_key_signature_v2: String,
    expires_at: DateTime<Utc>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeyPair {
    private_key: String,
    public_key: String,
}

#[derive(Deserialize)]
struct SignedProfile {
    name: String,
    properties: Vec<SignedProperty>,
}

#[derive(Deserialize)]
struct SignedProperty {
    name: String,
    value: String,
    signature: String,
}

/// Proves `account` to the backend at `origin`.
#[tracing::instrument(skip_all)]
pub async fn prove(
    account: &Credentials,
    origin: &str,
) -> Result<Proven, MinecraftAuthenticationError> {
    let id = account.offline_profile.id;
    let fake = fake_mojang(account);
    let services = fake
        .as_deref()
        .unwrap_or("https://api.minecraftservices.com");
    let sessions = fake
        .as_deref()
        .unwrap_or("https://sessionserver.mojang.com");
    let (certificate, profile) = tokio::try_join!(
        read_mojang::<Certificate>(
            MinecraftAuthStep::PlayerCertificate,
            |client| {
                client
                    .post(format!("{services}/player/certificates"))
                    .header("Content-Type", "application/json")
                    .bearer_auth(&account.access_token)
                    .body("")
            }
        ),
        read_mojang::<SignedProfile>(
            MinecraftAuthStep::SignedProfile,
            |client| {
                client.get(format!(
                    "{sessions}/session/minecraft/profile/{}?unsigned=false",
                    id.simple()
                ))
            }
        ),
    )?;
    // By Mojang's clock, so a computer whose clock is wrong can still sign in.
    let signed_at = certificate.date.timestamp_millis();
    let certificate = certificate.value;
    let name = profile.value.name;
    let textures = profile
        .value
        .properties
        .into_iter()
        .find(|property| property.name == "textures")
        .ok_or(MinecraftAuthenticationError::UnreadableKey)?;

    let message = format!(
        "amberite sign-in\n{origin}\n{id}\n{signed_at}\nend of amberite sign-in"
    );
    let signature =
        sign(&pem(&certificate.key_pair.private_key)?, message.as_bytes())?;
    Ok(Proven {
        proof: MinecraftProof {
            id: id.to_string(),
            signed_at: signed_at as u64,
            signature: Uint8Array(signature),
            certificate: PlayerCertificate {
                public_key: Uint8Array(pem(&certificate.key_pair.public_key)?),
                expires_at: certificate.expires_at.timestamp_millis() as u64,
                signature: Uint8Array(base64(
                    &certificate.public_key_signature_v2,
                )?),
            },
            profile: SignedTextures {
                value: textures.value,
                signature: Uint8Array(base64(&textures.signature)?),
            },
        },
        name,
    })
}

/// The dev runner's stand-in for Mojang, which vouches for the accounts a fixture made up.
fn fake_mojang(account: &Credentials) -> Option<String> {
    (cfg!(debug_assertions) && account.access_token.starts_with("dev:"))
        .then(|| std::env::var("DEV_MOJANG_URL").ok())
        .flatten()
}

fn sign(
    private_key: &[u8],
    message: &[u8],
) -> Result<Vec<u8>, MinecraftAuthenticationError> {
    let unreadable = |_| MinecraftAuthenticationError::UnreadableKey;
    let key = RsaKeyPair::from_pkcs8(private_key)
        .or_else(|_| RsaKeyPair::from_der(private_key))
        .map_err(unreadable)?;
    let mut signature = vec![0; key.public().modulus_len()];
    key.sign(
        &RSA_PKCS1_SHA256,
        &ring::rand::SystemRandom::new(),
        message,
        &mut signature,
    )
    .map_err(|_| MinecraftAuthenticationError::UnreadableKey)?;
    Ok(signature)
}

fn pem(text: &str) -> Result<Vec<u8>, MinecraftAuthenticationError> {
    base64(
        &text
            .lines()
            .filter(|line| !line.starts_with("-----"))
            .flat_map(|line| line.trim().chars())
            .collect::<String>(),
    )
}

fn base64(text: &str) -> Result<Vec<u8>, MinecraftAuthenticationError> {
    BASE64_STANDARD
        .decode(text)
        .map_err(|_| MinecraftAuthenticationError::UnreadableKey)
}
