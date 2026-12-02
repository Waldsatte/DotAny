// The iPhone side of DotAny's pages. lib/app.js calls these methods through the Rust command `native`; each answers with
// JSON, or with nothing (null) when the person cancelled or the file could not be read.
//
// Where files live:
//   Documents                   DotAny's own folder, shown in Files as On My iPhone › DotAny: new documents, and files
//                               opened from apps that do not let DotAny write back (chats, mail)
//   Application Support/DotAny  copies of files that are written back to where they came from (Linked/<hash>/<name>)
// Documents/Inbox is the system's: it puts files there itself and an app may only read and delete them, so DotAny moves
// what it finds there up into Documents.
//
// Files and folders outside the app are reached through security-scoped bookmarks, kept in UserDefaults: a bookmark
// opens the file or folder again after the app is restarted. The app's own paths change when the app is updated (its
// container moves), so a copy is remembered by its path below the home folder, not by its full path.
import Photos
import Tauri
import UIKit
import UniformTypeIdentifiers
import WebKit

struct PathArgs: Decodable { let path: String }
struct NamedArgs: Decodable {
  let path: String
  let name: String?
}
struct UriArgs: Decodable { let uri: String }
struct RelinkArgs: Decodable {
  let from: String
  let to: String
  let name: String
}
struct BarsArgs: Decodable {
  let color: String
  let dark: Bool
}
struct TurnArgs: Decodable { let o: String }

struct FileOut: Encodable {
  let path: String
  let name: String
  let size: Int64
}
struct FilesOut: Encodable { let files: [FileOut] }
struct Listed: Encodable {
  let uri: String
  let name: String
  let size: Int64
  let modified: Double
  let folder: String
}
struct ListedOut: Encodable { let files: [Listed] }
struct FolderOut: Encodable {
  let uri: String
  let name: String
}
struct DirOut: Encodable { let path: String }
struct OkOut: Encodable { let ok: Bool }

// a document picker's answer: the chosen URLs, or nil when cancelled
final class Picked: NSObject, UIDocumentPickerDelegate {
  let done: ([URL]?) -> Void
  init(_ done: @escaping ([URL]?) -> Void) { self.done = done }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done(urls) }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done(nil) }
}

class DotAnyPlugin: Plugin {
  static weak var shared: DotAnyPlugin?
  private static var hooked = false
  private static var barHooked = false
  static var barStyle: UIStatusBarStyle = .default

  weak var webview: WKWebView?
  let fm = FileManager.default
  let defaults = UserDefaults.standard
  private var waiting: [Picked] = []
  // files opened with DotAny from other apps, not yet taken by a page
  private var pending: [FileOut] = []
  private let lock = NSLock()

  override func load(webview: WKWebView) {
    self.webview = webview
    DotAnyPlugin.shared = self
    DispatchQueue.main.async {
      self.hookOpenURL()
      self.fitSafeArea(webview, tries: 10)
      // see-through, so what shows between one page and the next is the colour setBars gives the view behind it, not
      // the web view's own white
      webview.isOpaque = false
      webview.backgroundColor = .clear
      webview.scrollView.backgroundColor = .clear
    }
  }

  // ---- places ----

  var documents: URL { fm.urls(for: .documentDirectory, in: .userDomainMask)[0] }
  var home: URL {
    fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("DotAny", isDirectory: true)
  }
  func made(_ url: URL) -> URL {
    try? fm.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }
  // a name not yet taken in a folder: "a.pdf", then "a (2).pdf", "a (3).pdf" …
  func unique(_ dir: URL, _ name: String) -> URL {
    let stem = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
    var url = dir.appendingPathComponent(name), n = 2
    while fm.fileExists(atPath: url.path) {
      url = dir.appendingPathComponent(ext.isEmpty ? "\(stem) (\(n))" : "\(stem) (\(n)).\(ext)")
      n += 1
    }
    return url
  }
  // the same short name for the same text on every run (Swift's own hashValue changes from run to run)
  func stableHash(_ s: String) -> String {
    var h: UInt64 = 0xcbf2_9ce4_8422_2325
    for b in s.utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }
    return String(h, radix: 16)
  }
  func out(_ url: URL) -> FileOut {
    let size = ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? 0
    return FileOut(path: url.path, name: url.lastPathComponent, size: size)
  }

  // ---- reaching files outside the app ----

  func access<T>(_ url: URL, _ body: () throws -> T) rethrows -> T {
    let ok = url.startAccessingSecurityScopedResource()
    defer { if ok { url.stopAccessingSecurityScopedResource() } }
    return try body()
  }
  func resolve(_ bookmark: Data) -> URL? {
    var stale = false
    return try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
  }
  // a copy through the file coordinator, so that a file in iCloud Drive is downloaded first
  func copy(_ src: URL, to dst: URL) -> Bool {
    var ok = false
    var err: NSError?
    NSFileCoordinator().coordinate(readingItemAt: src, options: [.withoutChanges], error: &err) { url in
      try? fm.removeItem(at: dst)
      ok = (try? fm.copyItem(at: url, to: dst)) != nil
    }
    return ok && err == nil
  }
  // writes the copy's bytes over the original, in place (a provider may refuse a new file beside it)
  func writeBack(_ local: URL, to target: URL) -> Bool {
    guard let data = try? Data(contentsOf: local) else { return false }
    var ok = false
    var err: NSError?
    NSFileCoordinator().coordinate(writingItemAt: target, options: [.forReplacing], error: &err) { url in
      ok = (try? data.write(to: url)) != nil
    }
    return ok && err == nil
  }

  // copies tied to their originals: below-home path -> ["bookmark": Data] or ["folder": id, "rel": path in the folder]
  func key(_ path: String) -> String {
    let h = NSHomeDirectory()
    return path.hasPrefix(h) ? String(path.dropFirst(h.count)) : path
  }
  var links: [String: [String: Any]] {
    get { defaults.dictionary(forKey: "dotany.links") as? [String: [String: Any]] ?? [:] }
    set { defaults.set(newValue, forKey: "dotany.links") }
  }
  func setLink(_ path: String, _ link: [String: Any]) {
    var all = links
    all[key(path)] = link
    links = all
  }
  // the folders chosen for Recent: ["id", "name", "bookmark"]
  var folderList: [[String: Any]] {
    get { defaults.array(forKey: "dotany.folders") as? [[String: Any]] ?? [] }
    set { defaults.set(newValue, forKey: "dotany.folders") }
  }
  func folderRoot(_ id: String) -> URL? {
    guard let f = folderList.first(where: { $0["id"] as? String == id }), let mark = f["bookmark"] as? Data else { return nil }
    return resolve(mark)
  }

  // a file handed to DotAny (picked, or opened from another app): a copy tied to it when it can be written back,
  // otherwise a copy of its own in Documents
  func take(_ url: URL) -> FileOut? {
    let docs = documents.resolvingSymlinksInPath().path, path = url.resolvingSymlinksInPath().path
    if path.hasPrefix(docs + "/Inbox/") {
      let dst = unique(documents, url.lastPathComponent)
      guard (try? fm.moveItem(at: url, to: dst)) != nil else { return nil }
      return out(dst)
    }
    if path.hasPrefix(docs + "/") { return out(url) }
    return access(url) { () -> FileOut? in
      let name = url.lastPathComponent
      if fm.isWritableFile(atPath: url.path), let mark = try? url.bookmarkData() {
        let dst = made(home.appendingPathComponent("Linked/\(stableHash(url.absoluteString))", isDirectory: true))
          .appendingPathComponent(name)
        guard copy(url, to: dst) else { return nil }
        setLink(dst.path, ["bookmark": mark])
        return out(dst)
      }
      let dst = unique(documents, name)
      return copy(url, to: dst) ? out(dst) : nil
    }
  }

  // ---- the system's pickers ----

  func top() -> UIViewController? {
    var vc = manager.viewController
    while let shown = vc?.presentedViewController { vc = shown }
    return vc
  }
  func present(_ picker: UIDocumentPickerViewController, _ done: @escaping ([URL]?) -> Void) {
    DispatchQueue.main.async {
      var waiter: Picked!
      waiter = Picked { urls in
        self.waiting.removeAll { $0 === waiter }
        done(urls)
      }
      self.waiting.append(waiter)
      picker.delegate = waiter
      guard let vc = self.top() else { return done(nil) }
      vc.present(picker, animated: true)
    }
  }

  @objc public func dir(_ invoke: Invoke) throws {
    invoke.resolve(DirOut(path: documents.path))
  }

  @objc public func pickFile(_ invoke: Invoke) throws {
    present(UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: false)) { urls in
      guard let url = urls?.first else { return invoke.resolve() }
      DispatchQueue.global(qos: .userInitiated).async {
        if let f = self.take(url) { invoke.resolve(f) } else { invoke.resolve() }
      }
    }
  }

  @objc public func pickFolder(_ invoke: Invoke) throws {
    present(UIDocumentPickerViewController(forOpeningContentTypes: [.folder])) { urls in
      guard let url = urls?.first, let mark = self.access(url, { try? url.bookmarkData() }) else { return invoke.resolve() }
      let id = UUID().uuidString, name = url.lastPathComponent
      self.folderList = self.folderList + [["id": id, "name": name, "bookmark": mark]]
      invoke.resolve(FolderOut(uri: id, name: name))
    }
  }

  @objc public func removeFolder(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UriArgs.self)
    folderList = folderList.filter { $0["id"] as? String != args.uri }
    invoke.resolve()
  }

  // every file in the chosen folders, three folders deep at most and 3000 files in all; hidden files (and the
  // placeholders of iCloud files not yet downloaded) are left out
  @objc public func listFolders(_ invoke: Invoke) throws {
    DispatchQueue.global(qos: .userInitiated).async {
      var files: [Listed] = []
      let keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
      for f in self.folderList {
        guard let id = f["id"] as? String, let name = f["name"] as? String, let mark = f["bookmark"] as? Data,
          let root = self.resolve(mark)
        else { continue }
        self.access(root) { () -> Void in
          guard
            let walk = self.fm.enumerator(
              at: root, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles, .skipsPackageDescendants])
          else { return }
          for case let url as URL in walk {
            guard files.count < 3000, let v = try? url.resourceValues(forKeys: Set(keys)) else { break }
            if v.isDirectory == true {
              if walk.level >= 3 { walk.skipDescendants() }
              continue
            }
            guard v.isRegularFile == true, url.path.hasPrefix(root.path) else { continue }
            let rel = String(url.path.dropFirst(root.path.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            files.append(
              Listed(
                uri: "\(id)/\(rel)", name: url.lastPathComponent, size: Int64(v.fileSize ?? 0),
                modified: (v.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000, folder: name))
          }
        }
      }
      invoke.resolve(ListedOut(files: files))
    }
  }

  // a file of a chosen folder ("<folder id>/<path in it>"): a fresh copy, tied to it
  @objc public func openUri(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UriArgs.self)
    DispatchQueue.global(qos: .userInitiated).async {
      guard let cut = args.uri.firstIndex(of: "/") else { return invoke.resolve() }
      let id = String(args.uri[..<cut]), rel = String(args.uri[args.uri.index(after: cut)...])
      guard let root = self.folderRoot(id) else { return invoke.resolve() }
      let got = self.access(root) { () -> FileOut? in
        let src = root.appendingPathComponent(rel)
        let dst = self.made(self.home.appendingPathComponent("Linked/\(self.stableHash(args.uri))", isDirectory: true))
          .appendingPathComponent(src.lastPathComponent)
        guard self.copy(src, to: dst) else { return nil }
        self.setLink(dst.path, ["folder": id, "rel": rel])
        return self.out(dst)
      }
      if let f = got { invoke.resolve(f) } else { invoke.resolve() }
    }
  }

  // after the copy is written: the same bytes go back to where it came from
  @objc public func syncBack(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathArgs.self)
    guard let link = links[key(args.path)] else { return invoke.resolve(OkOut(ok: false)) }
    let local = URL(fileURLWithPath: args.path)
    var ok = false
    if let mark = link["bookmark"] as? Data, let target = resolve(mark) {
      ok = access(target) { writeBack(local, to: target) }
    } else if let id = link["folder"] as? String, let rel = link["rel"] as? String, let root = folderRoot(id) {
      ok = access(root) { writeBack(local, to: root.appendingPathComponent(rel)) }
    }
    invoke.resolve(OkOut(ok: ok))
  }

  // the copy was renamed: a file of a chosen folder is renamed there too; a single file reached by a bookmark keeps
  // its name (renaming it would need its folder)
  @objc public func relink(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(RelinkArgs.self)
    var all = links
    guard var link = all.removeValue(forKey: key(args.from)) else { return invoke.resolve() }
    if let id = link["folder"] as? String, let rel = link["rel"] as? String, let root = folderRoot(id) {
      access(root) {
        let src = root.appendingPathComponent(rel)
        let dst = src.deletingLastPathComponent().appendingPathComponent(args.name)
        if !fm.fileExists(atPath: dst.path), (try? fm.moveItem(at: src, to: dst)) != nil {
          let up = (rel as NSString).deletingLastPathComponent
          link["rel"] = up.isEmpty ? args.name : up + "/" + args.name
        }
      }
    }
    all[key(args.to)] = link
    links = all
    invoke.resolve()
  }

  @objc public func share(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathArgs.self)
    DispatchQueue.main.async {
      guard let vc = self.top() else { return invoke.resolve() }
      let sheet = UIActivityViewController(activityItems: [URL(fileURLWithPath: args.path)], applicationActivities: nil)
      if let pop = sheet.popoverPresentationController {
        pop.sourceView = vc.view
        pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
      }
      vc.present(sheet, animated: true)
      invoke.resolve()
    }
  }

  // the system's "save to Files": a copy under the given name, wherever the person puts it
  @objc public func saveTo(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(NamedArgs.self)
    var url = URL(fileURLWithPath: args.path)
    if let name = args.name, name != url.lastPathComponent {
      let named = made(fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true))
        .appendingPathComponent(name)
      guard (try? fm.copyItem(at: url, to: named)) != nil else { return invoke.resolve(OkOut(ok: false)) }
      url = named
    }
    present(UIDocumentPickerViewController(forExporting: [url], asCopy: true)) { urls in
      invoke.resolve(OkOut(ok: urls?.isEmpty == false))
    }
  }

  // into the photo library as it is (the file's own format, its name kept as the original's)
  @objc public func saveToPhotos(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(NamedArgs.self)
    let url = URL(fileURLWithPath: args.path)
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else { return invoke.resolve(OkOut(ok: false)) }
      let video = UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) ?? false
      PHPhotoLibrary.shared().performChanges({
        let options = PHAssetResourceCreationOptions()
        options.originalFilename = args.name ?? url.lastPathComponent
        PHAssetCreationRequest.forAsset().addResource(with: video ? .video : .photo, fileURL: url, options: options)
      }) { ok, _ in invoke.resolve(OkOut(ok: ok)) }
    }
  }

  @objc public func haptic(_ invoke: Invoke) throws {
    DispatchQueue.main.async { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    invoke.resolve()
  }

  // ---- the screen ----

  // the page sits between the status bar and the home indicator, like on Android; those strips take the page's
  // ground colour (setBars). The webview may not be in the window yet when the plugin loads: it is tried again.
  func fitSafeArea(_ webview: WKWebView, tries: Int) {
    guard let parent = webview.superview else {
      if tries > 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.fitSafeArea(webview, tries: tries - 1) }
      }
      return
    }
    webview.translatesAutoresizingMaskIntoConstraints = false
    let safe = parent.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      webview.topAnchor.constraint(equalTo: safe.topAnchor),
      webview.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
      webview.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
      webview.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
    ])
    webview.scrollView.contentInsetAdjustmentBehavior = .never
  }

  @objc public func setBars(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BarsArgs.self)
    let hex = UInt32(args.color.dropFirst(), radix: 16) ?? 0xFFFFFF
    let color = UIColor(
      red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255,
      alpha: 1)
    DispatchQueue.main.async {
      self.webview?.superview?.backgroundColor = color
      self.webview?.window?.backgroundColor = color
      DotAnyPlugin.barStyle = args.dark ? .lightContent : .darkContent
      self.hookStatusBar()
      self.manager.viewController?.setNeedsStatusBarAppearanceUpdate()
    }
    invoke.resolve()
  }

  // The status bar's text follows the view controller's preferredStatusBarStyle, and the view controller is Tauri's:
  // its class is given one that answers DotAnyPlugin.barStyle.
  func hookStatusBar() {
    guard !DotAnyPlugin.barHooked, let vc = manager.viewController, let cls = object_getClass(vc) else { return }
    DotAnyPlugin.barHooked = true
    let sel = #selector(getter: UIViewController.preferredStatusBarStyle)
    let block: @convention(block) (AnyObject) -> Int = { _ in DotAnyPlugin.barStyle.rawValue }
    let imp = imp_implementationWithBlock(block)
    if !class_addMethod(cls, sel, imp, "q@:"), let method = class_getInstanceMethod(cls, sel) {
      method_setImplementation(method, imp)
    }
  }

  @objc public func setOrientation(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TurnArgs.self)
    let mask: UIInterfaceOrientationMask =
      args.o == "landscape" ? .landscape : args.o == "portrait" ? .portrait : .allButUpsideDown
    DispatchQueue.main.async {
      if #available(iOS 16.0, *), let scene = self.webview?.window?.windowScene {
        self.top()?.setNeedsUpdateOfSupportedInterfaceOrientations()
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
      }
    }
    invoke.resolve()
  }

  // ---- files opened with DotAny from other apps ----

  @objc public func takeIncoming(_ invoke: Invoke) throws {
    lock.lock()
    let files = pending
    pending = []
    lock.unlock()
    invoke.resolve(FilesOut(files: files))
  }

  func arrived(_ url: URL) {
    guard url.isFileURL else { return }
    DispatchQueue.global(qos: .userInitiated).async {
      guard let f = self.take(url) else { return }
      self.lock.lock()
      self.pending.append(f)
      self.lock.unlock()
      DispatchQueue.main.async {
        self.webview?.evaluateJavaScript("window.__dotanyIncoming && window.__dotanyIncoming()", completionHandler: nil)
      }
    }
  }

  // The app delegate is Tauri's, so its application(_:open:options:) is wrapped here: DotAny takes the file first,
  // while the URL still carries its permission (a file opened in place from Files is only readable through that
  // very URL object), then the original runs.
  func hookOpenURL() {
    guard !DotAnyPlugin.hooked, let delegate = UIApplication.shared.delegate, let cls = object_getClass(delegate) else {
      return
    }
    DotAnyPlugin.hooked = true
    let sel = NSSelectorFromString("application:openURL:options:")
    typealias Original = @convention(c) (AnyObject, Selector, UIApplication, NSURL, NSDictionary) -> Bool
    let method = class_getInstanceMethod(cls, sel)
    let originalImp = method.map { method_getImplementation($0) }
    let block: @convention(block) (AnyObject, UIApplication, NSURL, NSDictionary) -> Bool = { me, app, url, options in
      DotAnyPlugin.shared?.arrived(url as URL)
      guard let imp = originalImp else { return true }
      return unsafeBitCast(imp, to: Original.self)(me, sel, app, url, options)
    }
    let imp = imp_implementationWithBlock(block)
    if let method = method { method_setImplementation(method, imp) } else { _ = class_addMethod(cls, sel, imp, "B@:@@@") }
  }
}

@_cdecl("init_plugin_dotany")
func initPlugin() -> Plugin {
  return DotAnyPlugin()
}
