//! Office's own encryption of its documents ([MS-OFFCRYPTO], ECMA-376 Part 2): a .docx, .xlsx or .pptx with a password
//! to open is not a zip at all but a compound file. Its stream "EncryptedPackage" is the zip, encrypted, and its stream
//! "EncryptionInfo" says how.
//!
//! - `unlock` reads both kinds Office and others write: Agile Encryption (Office 2010 and later, WPS Office,
//!   LibreOffice; AES with SHA-1 to SHA-512) and Standard Encryption (Office 2007; AES-128 to AES-256 in ECB mode with
//!   SHA-1).
//! - `lock` writes Agile Encryption the way Office writes it now: AES-256 in CBC mode, SHA-512, 100 000 rounds of the
//!   password hash, and the HMAC over the encrypted package that Office checks when it opens the file.
//!
//! The only way in is the password: nothing here guesses one or goes around it. Other encryptions an Office file can
//! carry (the extensible kind, certificates instead of a password, rights management) are told apart and refused as
//! `Unsupported`. The RC4 encryption of the old binary formats (.doc, .xls, .ppt) is a different scheme, kept inside
//! those formats' own streams, and isn't handled here; `is_locked` is false for those files.

use base64::Engine;
use std::io::{Cursor, Read, Write};

/// The first bytes of every compound file.
pub const CFB: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// Why an encrypted file couldn't be opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// The password doesn't open it (or none was given).
    Password,
    /// Encrypted in a way this crate doesn't read: with a certificate, by rights management, or by an algorithm
    /// other than AES.
    Unsupported,
    /// Not a readable encrypted Office file.
    Damaged,
}

/// Whether these bytes are an Office document encrypted with a password: a compound file with both streams.
pub fn is_locked(bytes: &[u8]) -> bool {
    if !bytes.starts_with(&CFB) {
        return false;
    }
    // the streams' names are in the directory in UTF-16: a quick look before the compound file is read
    let needle: Vec<u8> = "EncryptionInfo".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    if !bytes.windows(needle.len()).any(|w| w == needle.as_slice()) {
        return false;
    }
    cfb::CompoundFile::open(Cursor::new(bytes))
        .map(|c| c.is_stream("/EncryptionInfo") && c.is_stream("/EncryptedPackage"))
        .unwrap_or(false)
}

/// The package inside an encrypted Office file (a zip: the .docx, .xlsx or .pptx itself), with its password.
pub fn unlock(bytes: &[u8], password: &str) -> Result<Vec<u8>, Error> {
    if !bytes.starts_with(&CFB) {
        return Err(Error::Damaged);
    }
    let mut c = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|_| Error::Damaged)?;
    let info = read_stream(&mut c, "/EncryptionInfo")?;
    let package = read_stream(&mut c, "/EncryptedPackage")?;
    if info.len() < 8 {
        return Err(Error::Damaged);
    }
    let (major, minor) = (u16le(&info, 0), u16le(&info, 2));
    match (major, minor) {
        (4, 4) => agile::unlock(&info[8..], &package, password),
        (2..=4, 2) => standard::unlock(&info, &package, password),
        // 3.3 and 4.3: the extensible encryption, a program's own plug-in
        _ => Err(Error::Unsupported),
    }
}

/// `package` (a .docx, .xlsx or .pptx) encrypted with `password`, as Office encrypts it now: Agile Encryption, AES-256,
/// SHA-512. A new salt and key each time.
pub fn lock(package: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let (info, encrypted) = agile::lock(package, password)?;
    write_compound(&info, &encrypted).map_err(|e| e.to_string())
}

fn read_stream<F: Read + std::io::Seek>(c: &mut cfb::CompoundFile<F>, path: &str) -> Result<Vec<u8>, Error> {
    let mut s = c.open_stream(path).map_err(|_| Error::Damaged)?;
    let mut out = Vec::new();
    s.read_to_end(&mut out).map_err(|_| Error::Damaged)?;
    Ok(out)
}

fn u16le(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

fn u32le(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect()
}

/// The size the encrypted package says the plain one has, and the encrypted bytes after it.
fn package_parts(package: &[u8]) -> Result<(usize, &[u8]), Error> {
    let head = package.get(..8).ok_or(Error::Damaged)?;
    let size = u64::from_le_bytes(head.try_into().map_err(|_| Error::Damaged)?);
    let body = &package[8..];
    if size > body.len() as u64 {
        return Err(Error::Damaged);
    }
    Ok((size as usize, body))
}

// ---------- the hashes and AES, for any of the sizes the files name ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Hash {
    Sha1,
    Sha256,
    Sha384,
    Sha512,
}

macro_rules! digest_of {
    ($h:ty, $parts:expr) => {{
        use sha2::Digest;
        let mut d = <$h>::new();
        for p in $parts {
            d.update(p);
        }
        d.finalize().to_vec()
    }};
}

macro_rules! hmac_of {
    ($h:ty, $key:expr, $data:expr) => {{
        use hmac::{KeyInit, Mac};
        let mut m = hmac::Hmac::<$h>::new_from_slice($key).expect("HMAC takes a key of any length");
        m.update($data);
        m.finalize().into_bytes().to_vec()
    }};
}

impl Hash {
    fn named(s: &str) -> Option<Hash> {
        Some(match s.to_ascii_uppercase().replace('-', "").as_str() {
            "SHA1" => Hash::Sha1,
            "SHA256" => Hash::Sha256,
            "SHA384" => Hash::Sha384,
            "SHA512" => Hash::Sha512,
            _ => return None,
        })
    }

    fn len(self) -> usize {
        match self {
            Hash::Sha1 => 20,
            Hash::Sha256 => 32,
            Hash::Sha384 => 48,
            Hash::Sha512 => 64,
        }
    }

    fn of(self, parts: &[&[u8]]) -> Vec<u8> {
        match self {
            Hash::Sha1 => digest_of!(sha1::Sha1, parts),
            Hash::Sha256 => digest_of!(sha2::Sha256, parts),
            Hash::Sha384 => digest_of!(sha2::Sha384, parts),
            Hash::Sha512 => digest_of!(sha2::Sha512, parts),
        }
    }

    fn hmac(self, key: &[u8], data: &[u8]) -> Vec<u8> {
        match self {
            Hash::Sha1 => hmac_of!(sha1::Sha1, key, data),
            Hash::Sha256 => hmac_of!(sha2::Sha256, key, data),
            Hash::Sha384 => hmac_of!(sha2::Sha384, key, data),
            Hash::Sha512 => hmac_of!(sha2::Sha512, key, data),
        }
    }

    /// The password hashed with its salt, then hashed again `spin` times with the round's number in front: the slow
    /// part, which is what makes trying passwords expensive.
    fn password(self, salt: &[u8], password: &str, spin: u32) -> Vec<u8> {
        let mut h = self.of(&[salt, &utf16(password)]);
        for i in 0..spin {
            h = self.of(&[&i.to_le_bytes(), &h]);
        }
        h
    }
}

/// `b` cut or padded with 0x36 to `len` bytes: how both encryptions fit a hash to a key or an IV.
fn fit(mut b: Vec<u8>, len: usize) -> Vec<u8> {
    b.resize(len, 0x36);
    b
}

macro_rules! cbc_run {
    ($c:ty, $mode:ident, $trait:ident, $f:ident, $key:expr, $iv:expr, $data:expr) => {{
        use aes::cipher::{KeyIvInit, $trait};
        let mut m = cbc::$mode::<$c>::new_from_slices($key, $iv).map_err(|_| Error::Damaged)?;
        for ch in $data.chunks_exact_mut(16) {
            let mut b = aes::Block::default();
            b.copy_from_slice(ch);
            m.$f(&mut b);
            ch.copy_from_slice(&b);
        }
    }};
}

/// AES in CBC mode over whole blocks, the key's length choosing AES-128, -192 or -256.
fn cbc_decrypt(key: &[u8], iv: &[u8], data: &mut [u8]) -> Result<(), Error> {
    if data.len() % 16 != 0 || iv.len() != 16 {
        return Err(Error::Damaged);
    }
    match key.len() {
        16 => cbc_run!(aes::Aes128, Decryptor, BlockModeDecrypt, decrypt_block, key, iv, data),
        24 => cbc_run!(aes::Aes192, Decryptor, BlockModeDecrypt, decrypt_block, key, iv, data),
        32 => cbc_run!(aes::Aes256, Decryptor, BlockModeDecrypt, decrypt_block, key, iv, data),
        _ => return Err(Error::Unsupported),
    }
    Ok(())
}

fn cbc_encrypt(key: &[u8], iv: &[u8], data: &mut [u8]) -> Result<(), Error> {
    if data.len() % 16 != 0 || iv.len() != 16 {
        return Err(Error::Damaged);
    }
    match key.len() {
        16 => cbc_run!(aes::Aes128, Encryptor, BlockModeEncrypt, encrypt_block, key, iv, data),
        24 => cbc_run!(aes::Aes192, Encryptor, BlockModeEncrypt, encrypt_block, key, iv, data),
        32 => cbc_run!(aes::Aes256, Encryptor, BlockModeEncrypt, encrypt_block, key, iv, data),
        _ => return Err(Error::Unsupported),
    }
    Ok(())
}

/// `data` padded with zeros to whole AES blocks.
fn blocks(data: &[u8]) -> Vec<u8> {
    let mut v = data.to_vec();
    v.resize(data.len().div_ceil(16) * 16, 0);
    v
}

fn random(n: usize) -> Result<Vec<u8>, String> {
    let mut v = vec![0u8; n];
    getrandom::fill(&mut v).map_err(|e| e.to_string())?;
    Ok(v)
}

// ---------- the compound file a locked package is written into ----------

/// A string as the data spaces' structures write it: its length in bytes, UTF-16, padded to four bytes.
fn lp_p4(s: &str) -> Vec<u8> {
    let b = utf16(s);
    let mut out = (b.len() as u32).to_le_bytes().to_vec();
    out.extend_from_slice(&b);
    out.resize(out.len().div_ceil(4) * 4, 0);
    out
}

fn le32(v: u32) -> [u8; 4] {
    v.to_le_bytes()
}

/// The "\x06DataSpaces" storage Office writes beside the encrypted package: it says the package went through the
/// encryption transform. [MS-OFFCRYPTO] 2.1 and 2.3.
fn data_spaces() -> Vec<(&'static str, Vec<u8>)> {
    let version = {
        let mut v = lp_p4("Microsoft.Container.DataSpaces");
        for _ in 0..3 {
            v.extend_from_slice(&[1, 0, 0, 0]); // reader, updater and writer version 1.0
        }
        v
    };
    let map = {
        let mut entry = Vec::new();
        entry.extend_from_slice(&le32(1)); // one reference component
        entry.extend_from_slice(&le32(0)); // a stream
        entry.extend_from_slice(&lp_p4("EncryptedPackage"));
        entry.extend_from_slice(&lp_p4("StrongEncryptionDataSpace"));
        let mut v = Vec::new();
        v.extend_from_slice(&le32(8)); // header length
        v.extend_from_slice(&le32(1)); // one entry
        v.extend_from_slice(&le32(entry.len() as u32 + 4));
        v.extend_from_slice(&entry);
        v
    };
    let space = {
        let mut v = Vec::new();
        v.extend_from_slice(&le32(8));
        v.extend_from_slice(&le32(1));
        v.extend_from_slice(&lp_p4("StrongEncryptionTransform"));
        v
    };
    let primary = {
        let id = lp_p4("{FF9A3F03-56EF-4613-BDD5-5A41C1D07246}");
        let mut v = Vec::new();
        v.extend_from_slice(&le32(8 + id.len() as u32)); // the header's length: itself, the type and the ID
        v.extend_from_slice(&le32(1)); // a password transform
        v.extend_from_slice(&id);
        v.extend_from_slice(&lp_p4("Microsoft.Container.EncryptionTransform"));
        for _ in 0..3 {
            v.extend_from_slice(&[1, 0, 0, 0]);
        }
        v.extend_from_slice(&le32(0)); // no encryption name
        v.extend_from_slice(&le32(0)); // block size
        v.extend_from_slice(&le32(0)); // cipher mode
        v.extend_from_slice(&le32(4)); // reserved, always 4
        v
    };
    vec![
        ("/\u{6}DataSpaces/Version", version),
        ("/\u{6}DataSpaces/DataSpaceMap", map),
        ("/\u{6}DataSpaces/DataSpaceInfo/StrongEncryptionDataSpace", space),
        ("/\u{6}DataSpaces/TransformInfo/StrongEncryptionTransform/\u{6}Primary", primary),
    ]
}

fn write_compound(info: &[u8], package: &[u8]) -> std::io::Result<Vec<u8>> {
    // version 3 (512-byte sectors), as Office writes them
    let mut c = cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new()))?;
    c.create_storage_all("/\u{6}DataSpaces/DataSpaceInfo")?;
    c.create_storage_all("/\u{6}DataSpaces/TransformInfo/StrongEncryptionTransform")?;
    for (path, bytes) in data_spaces() {
        c.create_stream(path)?.write_all(&bytes)?;
    }
    c.create_stream("/EncryptionInfo")?.write_all(info)?;
    c.create_stream("/EncryptedPackage")?.write_all(package)?;
    c.flush()?;
    Ok(c.into_inner().into_inner())
}

mod agile;
mod standard;

#[cfg(test)]
mod tests;
