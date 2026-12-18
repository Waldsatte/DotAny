//! Standard Encryption ([MS-OFFCRYPTO] 2.3.4.5–2.3.4.9), what Office 2007 wrote: EncryptionInfo version 2.2, 3.2 or
//! 4.2, a binary header naming AES-128, -192 or -256 and SHA-1, then the verifier. The whole package is one run of AES
//! in ECB mode with a key made from the password by 50 000 rounds of SHA-1.

use super::*;

const AES128: u32 = 0x660E;
const AES192: u32 = 0x660F;
const AES256: u32 = 0x6610;
const SHA1: u32 = 0x8004;
/// The header's flags: CryptoAPI, AES, and a key from somewhere other than a password.
const F_CRYPTOAPI: u32 = 0x04;
const F_EXTERNAL: u32 = 0x10;
const F_AES: u32 = 0x20;
const SPIN: u32 = 50_000;

macro_rules! ecb_run {
    ($c:ty, $trait:ident, $f:ident, $key:expr, $data:expr) => {{
        use aes::cipher::{KeyInit, $trait};
        let c = <$c>::new_from_slice($key).map_err(|_| Error::Damaged)?;
        for ch in $data.chunks_exact_mut(16) {
            let mut b = aes::Block::default();
            b.copy_from_slice(ch);
            c.$f(&mut b);
            ch.copy_from_slice(&b);
        }
    }};
}

fn ecb_decrypt(key: &[u8], data: &mut [u8]) -> Result<(), Error> {
    match key.len() {
        16 => ecb_run!(aes::Aes128, BlockCipherDecrypt, decrypt_block, key, data),
        24 => ecb_run!(aes::Aes192, BlockCipherDecrypt, decrypt_block, key, data),
        32 => ecb_run!(aes::Aes256, BlockCipherDecrypt, decrypt_block, key, data),
        _ => return Err(Error::Unsupported),
    }
    Ok(())
}

/// The key the password makes, `bytes` long ([MS-OFFCRYPTO] 2.3.4.7).
fn key(salt: &[u8], password: &str, bytes: usize) -> Vec<u8> {
    let h = Hash::Sha1.password(salt, password, SPIN);
    let h = Hash::Sha1.of(&[&h, &0u32.to_le_bytes()]);
    let derive = |pad: u8| {
        let mut buf = [pad; 64];
        for (b, x) in buf.iter_mut().zip(&h) {
            *b ^= x;
        }
        Hash::Sha1.of(&[&buf])
    };
    let mut k = derive(0x36);
    k.extend(derive(0x5c));
    k.truncate(bytes);
    k
}

/// The header's algorithm and key length, the salt and the encrypted verifier and its hash.
struct Header {
    key_bytes: usize,
    salt: Vec<u8>,
    verifier: Vec<u8>,
    verifier_hash: Vec<u8>,
}

fn header(info: &[u8]) -> Result<Header, Error> {
    let d = |at| u32le(info, at).ok_or(Error::Damaged);
    // after the version: the flags, the header's size, the header, the verifier
    let flags = d(4)?;
    let size = d(8)? as usize;
    let h = info.get(12..12 + size).ok_or(Error::Damaged)?;
    let hd = |at| u32le(h, at).ok_or(Error::Damaged);
    let (alg, hash, bits) = (hd(8)?, hd(12)?, hd(16)?);
    if flags & F_EXTERNAL != 0 || flags & (F_CRYPTOAPI | F_AES) != (F_CRYPTOAPI | F_AES) {
        return Err(Error::Unsupported);
    }
    let alg = if alg == 0 { AES128 } else { alg };
    let key_bytes = match (alg, bits) {
        (AES128, 0 | 128) => 16,
        (AES192, 192) => 24,
        (AES256, 256) => 32,
        _ => return Err(Error::Unsupported),
    };
    if hash != 0 && hash != SHA1 {
        return Err(Error::Unsupported);
    }
    let v = &info[12 + size..];
    let salt_size = u32le(v, 0).ok_or(Error::Damaged)? as usize;
    if salt_size != 16 {
        return Err(Error::Damaged);
    }
    let salt = v.get(4..20).ok_or(Error::Damaged)?.to_vec();
    let verifier = v.get(20..36).ok_or(Error::Damaged)?.to_vec();
    // the verifier's SHA-1 hash, 20 bytes, encrypted as two AES blocks
    let verifier_hash = v.get(40..72).ok_or(Error::Damaged)?.to_vec();
    Ok(Header { key_bytes, salt, verifier, verifier_hash })
}

/// `info` is the whole EncryptionInfo stream, its version included.
pub(crate) fn unlock(info: &[u8], package: &[u8], password: &str) -> Result<Vec<u8>, Error> {
    let h = header(info)?;
    let k = key(&h.salt, password, h.key_bytes);
    let mut verifier = h.verifier;
    ecb_decrypt(&k, &mut verifier)?;
    let mut hash = h.verifier_hash;
    ecb_decrypt(&k, &mut hash)?;
    if Hash::Sha1.of(&[&verifier]) != hash[..20] {
        return Err(Error::Password);
    }
    let (size, body) = package_parts(package)?;
    let mut out = body[..body.len() / 16 * 16].to_vec();
    ecb_decrypt(&k, &mut out)?;
    if out.len() < size {
        return Err(Error::Damaged);
    }
    out.truncate(size);
    Ok(out)
}

/// Standard Encryption the way Office 2007 wrote it (AES-128), for the tests: this crate never writes it.
#[cfg(test)]
pub(crate) fn lock(package: &[u8], password: &str) -> Vec<u8> {
    fn ecb_encrypt(key: &[u8], data: &mut [u8]) -> Result<(), Error> {
        ecb_run!(aes::Aes128, BlockCipherEncrypt, encrypt_block, key, data);
        Ok(())
    }
    let salt = random(16).unwrap();
    let k = key(&salt, password, 16);
    let verifier = random(16).unwrap();
    let mut enc_verifier = verifier.clone();
    ecb_encrypt(&k, &mut enc_verifier).unwrap();
    let mut enc_hash = blocks(&Hash::Sha1.of(&[&verifier]));
    ecb_encrypt(&k, &mut enc_hash).unwrap();

    let csp = utf16("Microsoft Enhanced RSA and AES Cryptographic Provider\0");
    let mut header = Vec::new();
    for v in [F_CRYPTOAPI | F_AES, 0, AES128, SHA1, 128, 0x18, 0, 0] {
        header.extend_from_slice(&v.to_le_bytes());
    }
    header.extend_from_slice(&csp);
    let mut info = vec![3, 0, 2, 0];
    info.extend_from_slice(&(F_CRYPTOAPI | F_AES).to_le_bytes());
    info.extend_from_slice(&(header.len() as u32).to_le_bytes());
    info.extend_from_slice(&header);
    info.extend_from_slice(&16u32.to_le_bytes());
    info.extend_from_slice(&salt);
    info.extend_from_slice(&enc_verifier);
    info.extend_from_slice(&20u32.to_le_bytes());
    info.extend_from_slice(&enc_hash);

    let mut stream = (package.len() as u64).to_le_bytes().to_vec();
    let mut body = blocks(package);
    ecb_encrypt(&k, &mut body).unwrap();
    stream.extend_from_slice(&body);
    write_compound(&info, &stream).unwrap()
}
