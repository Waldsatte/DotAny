//! Agile Encryption ([MS-OFFCRYPTO] 2.3.4.10–2.3.4.15): EncryptionInfo version 4.4, then XML naming the algorithms,
//! the salts and the encrypted keys. The password opens the key that encrypts the package; the package is encrypted in
//! segments of 4096 bytes, each with an IV of its own made from the segment's number.

use super::*;
use quick_xml::events::{BytesStart, Event};
use std::collections::HashMap;

/// The block keys the spec mixes into the password hash, one for each value the password's key encrypts.
const VERIFIER_INPUT: [u8; 8] = [0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79];
const VERIFIER_VALUE: [u8; 8] = [0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e];
const KEY_VALUE: [u8; 8] = [0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6];
const HMAC_KEY: [u8; 8] = [0x5f, 0xb2, 0xad, 0x01, 0x0c, 0xb9, 0xe1, 0xf6];
const HMAC_VALUE: [u8; 8] = [0xa0, 0x67, 0x7f, 0x02, 0xb2, 0x2c, 0x84, 0x33];

const SEGMENT: usize = 4096;
/// The most rounds of the password hash the spec allows; a file asking for more is not one Office wrote.
const MOST_SPIN: u32 = 10_000_000;
/// What `lock` writes, as Office does.
const SPIN: u32 = 100_000;

const PASSWORD_URI: &str = "http://schemas.microsoft.com/office/2006/keyEncryptor/password";

/// One element's attributes, by their local names.
type Attrs = HashMap<String, String>;

fn attrs(e: &BytesStart) -> Attrs {
    e.attributes()
        .flatten()
        .map(|a| {
            let k = a.key.local_name().as_ref().to_string();
            (k, a.value.to_string())
        })
        .collect()
}

/// The parts of the XML that matter: `keyData` (how the package is encrypted), the password's `encryptedKey`, and
/// whether there was a key encryptor of another kind (a certificate).
fn parse(xml: &[u8]) -> Result<(Attrs, Option<Attrs>, bool), Error> {
    let xml = xml.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(xml);
    let mut r = quick_xml::Reader::from_reader(xml);
    let (mut key_data, mut password, mut other) = (None, None, false);
    let mut uri = String::new();
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                "keyData" => key_data = Some(attrs(&e)),
                "keyEncryptor" => uri = attrs(&e).remove("uri").unwrap_or_default(),
                "encryptedKey" if uri == PASSWORD_URI => password = Some(attrs(&e)),
                "encryptedKey" => other = true,
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(_) => return Err(Error::Damaged),
            _ => {}
        }
    }
    Ok((key_data.ok_or(Error::Damaged)?, password, other))
}

/// How one of the two parts (the package, the password's key) is encrypted.
struct Scheme {
    hash: Hash,
    key_bytes: usize,
    block: usize,
    salt: Vec<u8>,
}

fn b64(a: &Attrs, k: &str) -> Result<Vec<u8>, Error> {
    let s = a.get(k).ok_or(Error::Damaged)?;
    base64::engine::general_purpose::STANDARD.decode(s.trim()).map_err(|_| Error::Damaged)
}

fn number(a: &Attrs, k: &str) -> Result<usize, Error> {
    a.get(k).and_then(|s| s.trim().parse().ok()).ok_or(Error::Damaged)
}

fn scheme(a: &Attrs) -> Result<Scheme, Error> {
    // AES in CBC mode is what Office, WPS and LibreOffice write; the spec's others (RC2, DES, 3DES, CFB) are not read
    if !a.get("cipherAlgorithm").is_some_and(|c| c == "AES")
        || !a.get("cipherChaining").is_some_and(|c| c == "ChainingModeCBC")
    {
        return Err(Error::Unsupported);
    }
    let hash = a.get("hashAlgorithm").and_then(|h| Hash::named(h)).ok_or(Error::Unsupported)?;
    let bits = number(a, "keyBits")?;
    let block = number(a, "blockSize")?;
    if !matches!(bits, 128 | 192 | 256) || block != 16 {
        return Err(Error::Unsupported);
    }
    let salt = b64(a, "saltValue")?;
    if salt.is_empty() || salt.len() > 64 {
        return Err(Error::Damaged);
    }
    Ok(Scheme { hash, key_bytes: bits / 8, block, salt })
}

/// An encrypted value of the XML, decrypted and cut to `len` bytes.
fn open_value(key: &[u8], iv: &[u8], mut v: Vec<u8>, len: usize) -> Result<Vec<u8>, Error> {
    cbc_decrypt(key, iv, &mut v)?;
    v.truncate(len);
    if v.len() < len {
        return Err(Error::Damaged);
    }
    Ok(v)
}

pub(crate) fn unlock(xml: &[u8], package: &[u8], password: &str) -> Result<Vec<u8>, Error> {
    let (key_data, key, other) = parse(xml)?;
    // a file whose only way in is a certificate
    let Some(key) = key else { return Err(if other { Error::Unsupported } else { Error::Damaged }) };
    let data = scheme(&key_data)?;
    let pass = scheme(&key)?;
    let spin = u32::try_from(number(&key, "spinCount")?).map_err(|_| Error::Damaged)?;
    if spin > MOST_SPIN {
        return Err(Error::Unsupported);
    }

    let hashed = pass.hash.password(&pass.salt, password, spin);
    let key_for = |block: &[u8]| fit(pass.hash.of(&[&hashed, block]), pass.key_bytes);
    let iv = fit(pass.salt.clone(), pass.block);
    let input = open_value(&key_for(&VERIFIER_INPUT), &iv, b64(&key, "encryptedVerifierHashInput")?, pass.salt.len())?;
    let value = open_value(&key_for(&VERIFIER_VALUE), &iv, b64(&key, "encryptedVerifierHashValue")?, pass.hash.len())?;
    if pass.hash.of(&[&input]) != value {
        return Err(Error::Password);
    }
    let secret = open_value(&key_for(&KEY_VALUE), &iv, b64(&key, "encryptedKeyValue")?, data.key_bytes)?;

    let (size, body) = package_parts(package)?;
    let mut out = Vec::with_capacity(size.div_ceil(16) * 16);
    for (i, seg) in body.chunks(SEGMENT).enumerate() {
        if out.len() >= size {
            break;
        }
        let iv = fit(data.hash.of(&[&data.salt, &(i as u32).to_le_bytes()]), data.block);
        // a last segment that isn't whole blocks: only the blocks it has are read
        let mut seg = seg[..seg.len() / 16 * 16].to_vec();
        cbc_decrypt(&secret, &iv, &mut seg)?;
        out.extend_from_slice(&seg);
    }
    if out.len() < size {
        return Err(Error::Damaged);
    }
    out.truncate(size);
    Ok(out)
}

/// The EncryptionInfo stream and the EncryptedPackage stream for `package`.
pub(crate) fn lock(package: &[u8], password: &str) -> Result<(Vec<u8>, Vec<u8>), String> {
    let hash = Hash::Sha512;
    let fail = |e: Error| format!("{e:?}");
    let data_salt = random(16)?;
    let key_salt = random(16)?;
    let secret = random(32)?;
    let verifier = random(16)?;

    let hashed = hash.password(&key_salt, password, SPIN);
    let key_for = |block: &[u8]| fit(hash.of(&[&hashed, block]), 32);
    let seal = |key: &[u8], iv: &[u8], v: &[u8]| -> Result<String, String> {
        let mut v = blocks(v);
        cbc_encrypt(key, iv, &mut v).map_err(fail)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(v))
    };
    let enc_input = seal(&key_for(&VERIFIER_INPUT), &key_salt, &verifier)?;
    let enc_value = seal(&key_for(&VERIFIER_VALUE), &key_salt, &hash.of(&[&verifier]))?;
    let enc_key = seal(&key_for(&KEY_VALUE), &key_salt, &secret)?;

    let mut stream = (package.len() as u64).to_le_bytes().to_vec();
    for (i, seg) in package.chunks(SEGMENT).enumerate() {
        let iv = fit(hash.of(&[&data_salt, &(i as u32).to_le_bytes()]), 16);
        let mut seg = blocks(seg);
        cbc_encrypt(&secret, &iv, &mut seg).map_err(fail)?;
        stream.extend_from_slice(&seg);
    }

    // the HMAC over the whole encrypted stream, with a key of its own; both kept encrypted with the package's key
    let hmac_key = random(hash.len())?;
    let hmac_value = hash.hmac(&hmac_key, &stream);
    let enc_hmac_key = seal(&secret, &fit(hash.of(&[&data_salt, &HMAC_KEY]), 16), &hmac_key)?;
    let enc_hmac_value = seal(&secret, &fit(hash.of(&[&data_salt, &HMAC_VALUE]), 16), &hmac_value)?;

    let b = |v: &[u8]| base64::engine::general_purpose::STANDARD.encode(v);
    let algo = r#"blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512""#;
    let xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n",
            "<encryption xmlns=\"http://schemas.microsoft.com/office/2006/encryption\" ",
            "xmlns:p=\"http://schemas.microsoft.com/office/2006/keyEncryptor/password\" ",
            "xmlns:c=\"http://schemas.microsoft.com/office/2006/keyEncryptor/certificate\">",
            "<keyData saltSize=\"16\" {algo} saltValue=\"{ds}\"/>",
            "<dataIntegrity encryptedHmacKey=\"{hk}\" encryptedHmacValue=\"{hv}\"/>",
            "<keyEncryptors><keyEncryptor uri=\"{uri}\">",
            "<p:encryptedKey spinCount=\"{spin}\" saltSize=\"16\" {algo} saltValue=\"{ks}\" ",
            "encryptedVerifierHashInput=\"{vi}\" encryptedVerifierHashValue=\"{vv}\" encryptedKeyValue=\"{ek}\"/>",
            "</keyEncryptor></keyEncryptors></encryption>"
        ),
        algo = algo,
        ds = b(&data_salt),
        hk = enc_hmac_key,
        hv = enc_hmac_value,
        uri = PASSWORD_URI,
        spin = SPIN,
        ks = b(&key_salt),
        vi = enc_input,
        vv = enc_value,
        ek = enc_key,
    );
    let mut info = vec![4, 0, 4, 0];
    info.extend_from_slice(&0x40u32.to_le_bytes());
    info.extend_from_slice(xml.as_bytes());
    Ok((info, stream))
}

/// The HMAC a file carries over its encrypted package, checked with the package's key: true when it matches.
#[cfg(test)]
pub(crate) fn integrity(info: &[u8], package: &[u8], password: &str) -> Result<bool, Error> {
    let (key_data, key, _) = parse(&info[8..])?;
    let key = key.ok_or(Error::Damaged)?;
    let data = scheme(&key_data)?;
    let pass = scheme(&key)?;
    let hashed = pass.hash.password(&pass.salt, password, number(&key, "spinCount")? as u32);
    let k = fit(pass.hash.of(&[&hashed, &KEY_VALUE]), pass.key_bytes);
    let secret = open_value(&k, &fit(pass.salt.clone(), 16), b64(&key, "encryptedKeyValue")?, data.key_bytes)?;
    let (_, integrity, _) = {
        let xml = &info[8..];
        let mut r = quick_xml::Reader::from_reader(xml);
        let mut found = None;
        loop {
            match r.read_event() {
                Ok(Event::Start(e)) | Ok(Event::Empty(e)) if e.local_name().as_ref() == "dataIntegrity" => {
                    found = Some(attrs(&e))
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
        ((), found.ok_or(Error::Damaged)?, ())
    };
    let iv = |block: &[u8]| fit(data.hash.of(&[&data.salt, block]), 16);
    let hk = open_value(&secret, &iv(&HMAC_KEY), b64(&integrity, "encryptedHmacKey")?, data.hash.len())?;
    let hv = open_value(&secret, &iv(&HMAC_VALUE), b64(&integrity, "encryptedHmacValue")?, data.hash.len())?;
    Ok(data.hash.hmac(&hk, package) == hv)
}
