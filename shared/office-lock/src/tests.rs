use super::*;
use std::path::Path;

/// A small zip with one entry: the package a lock wraps doesn't need to be a real document.
fn package(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i * 7 + i / 300) as u8).collect()
}

fn streams(file: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let mut c = cfb::CompoundFile::open(Cursor::new(file)).unwrap();
    (read_stream(&mut c, "/EncryptionInfo").unwrap(), read_stream(&mut c, "/EncryptedPackage").unwrap())
}

#[test]
fn agile_goes_round() {
    // sizes on and off the 4096-byte segments and the 16-byte blocks
    for len in [0, 1, 15, 16, 4095, 4096, 4097, 10_000] {
        let p = package(len);
        let locked = lock(&p, "secret").unwrap();
        assert!(is_locked(&locked), "{len}");
        assert_eq!(unlock(&locked, "secret").unwrap(), p, "{len}");
        assert_eq!(unlock(&locked, "Secret"), Err(Error::Password), "{len}");
    }
}

#[test]
fn a_password_in_any_script() {
    let p = package(5000);
    for pw in ["密码", "パスワード", "Kennwort ß", "🔒 lock", " leading space"] {
        let locked = lock(&p, pw).unwrap();
        assert_eq!(unlock(&locked, pw).unwrap(), p, "{pw}");
        assert_eq!(unlock(&locked, pw.trim()), if pw.trim() == pw { Ok(p.clone()) } else { Err(Error::Password) });
    }
}

#[test]
fn each_lock_is_new() {
    let p = package(100);
    assert_ne!(lock(&p, "a").unwrap(), lock(&p, "a").unwrap(), "fresh salts and key each time");
}

#[test]
fn what_lock_writes_is_what_office_writes() {
    let locked = lock(&package(9000), "pw").unwrap();
    assert!(locked.starts_with(&CFB));
    let mut c = cfb::CompoundFile::open(Cursor::new(&locked)).unwrap();
    assert_eq!(c.version(), cfb::Version::V3);
    for s in [
        "/\u{6}DataSpaces/Version",
        "/\u{6}DataSpaces/DataSpaceMap",
        "/\u{6}DataSpaces/DataSpaceInfo/StrongEncryptionDataSpace",
        "/\u{6}DataSpaces/TransformInfo/StrongEncryptionTransform/\u{6}Primary",
    ] {
        assert!(c.is_stream(s), "{s}");
    }
    // the transform's header is 0x58 bytes long, as in the files Office writes
    let primary = read_stream(&mut c, "/\u{6}DataSpaces/TransformInfo/StrongEncryptionTransform/\u{6}Primary").unwrap();
    assert_eq!(u32le(&primary, 0), Some(0x58));
    let (info, stream) = streams(&locked);
    assert_eq!(&info[..8], &[4, 0, 4, 0, 0x40, 0, 0, 0]);
    let xml = String::from_utf8(info[8..].to_vec()).unwrap();
    for part in [r#"keyBits="256""#, r#"hashAlgorithm="SHA512""#, r#"spinCount="100000""#, "dataIntegrity"] {
        assert!(xml.contains(part), "{part}");
    }
    assert_eq!(u64::from_le_bytes(stream[..8].try_into().unwrap()), 9000);
    assert_eq!(stream.len(), 8 + 9008);
    assert_eq!(agile::integrity(&info, &stream, "pw"), Ok(true), "the HMAC Office checks");
    let mut tampered = stream.clone();
    tampered[100] ^= 1;
    assert_eq!(agile::integrity(&info, &tampered, "pw"), Ok(false));
}

#[test]
fn standard_goes_round() {
    for len in [0, 1, 16, 4097, 12_345] {
        let p = package(len);
        let locked = standard::lock(&p, "secret");
        assert!(is_locked(&locked));
        assert_eq!(unlock(&locked, "secret").unwrap(), p, "{len}");
        assert_eq!(unlock(&locked, "secreT"), Err(Error::Password));
    }
}

#[test]
fn not_locked_or_not_readable() {
    assert!(!is_locked(b"PK\x03\x04 a zip"));
    assert!(!is_locked(&CFB));
    assert_eq!(unlock(b"PK\x03\x04", "x"), Err(Error::Damaged));
    // an old Excel file is a compound file without these streams
    let mut c = cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new())).unwrap();
    c.create_stream("/Workbook").unwrap().write_all(&[0; 600]).unwrap();
    c.flush().unwrap();
    let xls = c.into_inner().into_inner();
    assert!(!is_locked(&xls));
    assert_eq!(unlock(&xls, "x"), Err(Error::Damaged));
    // the extensible encryption (version 3.3) and a certificate-only file are told apart from damage
    let (_, stream) = streams(&lock(&package(10), "x").unwrap());
    let ext = write_compound(&[3, 0, 3, 0, 0, 0, 0, 0], &stream).unwrap();
    assert_eq!(unlock(&ext, "x"), Err(Error::Unsupported));
    let (info, _) = streams(&lock(&package(10), "x").unwrap());
    let cert = String::from_utf8(info.clone())
        .unwrap()
        .replace("keyEncryptor/password\"><p:", "keyEncryptor/certificate\"><c:");
    let cert = write_compound(cert.as_bytes(), &stream).unwrap();
    assert_eq!(unlock(&cert, "x"), Err(Error::Unsupported));
    // cut short: the package says it is longer than it is
    let mut short = stream.clone();
    short.truncate(12);
    assert_eq!(unlock(&write_compound(&info, &short).unwrap(), "x"), Err(Error::Damaged));
}

/// Files Word, Excel and PowerPoint (Microsoft 365 on Windows) saved themselves with a password and with personal
/// information removed, kept in `testdata/`. Each is a document with one line of text, "DotAny", and the password `DotAny-密码`.
#[test]
fn files_office_wrote() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata");
    for (name, inside) in [
        ("word.docx", "word/document.xml"),
        ("excel.xlsx", "xl/workbook.xml"),
        ("powerpoint.pptx", "ppt/presentation.xml"),
    ] {
        let bytes = std::fs::read(dir.join(name)).unwrap();
        assert!(is_locked(&bytes), "{name}");
        assert_eq!(unlock(&bytes, "DotAny-密码!"), Err(Error::Password), "{name}");
        let plain = unlock(&bytes, "DotAny-密码").unwrap();
        assert!(plain.starts_with(b"PK\x03\x04"), "{name}");
        let needle = inside.as_bytes();
        assert!(plain.windows(needle.len()).any(|w| w == needle), "{name} holds {inside}");
        let (info, stream) = streams(&bytes);
        assert_eq!(agile::integrity(&info, &stream, "DotAny-密码"), Ok(true), "{name}: Office's own HMAC");
        // and locked again by this crate, it opens the same
        assert_eq!(unlock(&lock(&plain, "DotAny-密码").unwrap(), "DotAny-密码").unwrap(), plain);
    }
}
