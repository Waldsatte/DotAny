package com.dotany.app

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.view.HapticFeedbackConstants
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

// The phone's side of DotAny: files come in from the system (open with, share, the file picker) and are copied into the
// app's own folder, so the pages and Rust only ever see plain paths; files go out through the system's share sheet,
// "save to" picker and photo library. The pages reach this through `window.DotAnyAndroid`.
class MainActivity : TauriActivity() {
  private var web: WebView? = null
  private val pending = JSONArray()
  // files shared through "Convert with DotAny": the page shows the converter for them instead of opening them
  private val converting = JSONArray()
  private var saveFrom: String? = null

  private val pick = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
    if (uri == null) { js("window.__dotanyPicked && window.__dotanyPicked(null)"); return@registerForActivityResult }
    Thread {
      val f = copyIn(uri)
      js("window.__dotanyPicked && window.__dotanyPicked(${f?.toString() ?: "null"})")
    }.start()
  }

  // folders the person chose to show on Recent (Download and the like): kept as tree URIs the app may read and write
  // after a restart, because the permission is taken as persistable
  private val prefs by lazy { getSharedPreferences("dotany", MODE_PRIVATE) }

  private val pickTree = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri: Uri? ->
    if (uri == null) { js("window.__dotanyFolder && window.__dotanyFolder(null)"); return@registerForActivityResult }
    try {
      contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
    } catch (e: Exception) {
      try { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (e2: Exception) { }
    }
    val f = JSONObject().put("uri", uri.toString()).put("name", treeName(uri))
    val list = folderList()
    var known = false
    for (i in 0 until list.length()) if (list.getJSONObject(i).getString("uri") == uri.toString()) known = true
    if (!known) { list.put(f); prefs.edit().putString("folders", list.toString()).apply() }
    js("window.__dotanyFolder && window.__dotanyFolder($f)")
  }

  private fun folderList(): JSONArray = try { JSONArray(prefs.getString("folders", "[]")) } catch (e: Exception) { JSONArray() }

  private fun treeName(tree: Uri): String = try {
    val doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    contentResolver.query(doc, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    } ?: "文件夹"
  } catch (e: Exception) { "文件夹" }

  // every file under a chosen folder, three levels down at most and a few thousand files at most
  private fun listTree(tree: Uri, out: JSONArray, folder: String) {
    val cols = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED,
    )
    fun walk(docId: String, depth: Int) {
      if (depth > 3 || out.length() >= 3000) return
      val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
      try {
        contentResolver.query(children, cols, null, null, null)?.use { c ->
          while (c.moveToNext() && out.length() < 3000) {
            val id = c.getString(0); val name = c.getString(1) ?: continue
            if (name.startsWith(".")) continue
            if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) { walk(id, depth + 1); continue }
            out.put(JSONObject()
              .put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString())
              .put("name", name).put("size", if (c.isNull(3)) 0 else c.getLong(3))
              .put("modified", if (c.isNull(4)) 0 else c.getLong(4)).put("folder", folder))
          }
        }
      } catch (e: Exception) { }
    }
    try { walk(DocumentsContract.getTreeDocumentId(tree), 0) } catch (e: Exception) { }
  }

  // a file the app works on as a copy of a document it may write back to: path of the copy -> the document's URI
  private fun link(path: String): String? = prefs.getString("link:$path", null)
  private fun setLink(path: String, uri: String?) {
    val e = prefs.edit()
    if (uri == null) e.remove("link:$path") else e.putString("link:$path", uri)
    e.apply()
  }

  private val create = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
    val uri = res.data?.data
    val from = saveFrom
    saveFrom = null
    if (res.resultCode != Activity.RESULT_OK || uri == null || from == null) { js("window.__dotanySaved && window.__dotanySaved(false)"); return@registerForActivityResult }
    Thread {
      val ok = try {
        contentResolver.openOutputStream(uri, "wt")?.use { out -> File(from).inputStream().use { it.copyTo(out) } }
        true
      } catch (e: Exception) { false }
      js("window.__dotanySaved && window.__dotanySaved($ok)")
    }.start()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // the page sits inside the system bars and above the keyboard; the bars take the page's own colour (setBars)
    val root = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }
    // the system's back: the page decides (close a card, go back to Recent); on Recent it leaves the app
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val w = web
        if (w == null) { finish(); return }
        w.evaluateJavascript("(window.__dotanyBack ? window.__dotanyBack() : false)") { r -> if (r != "true") moveTaskToBack(true) }
      }
    })
    receive(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receive(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    web = webView
    // a film or a song starts on open, as the players do; without this the page must wait for a tap
    webView.settings.mediaPlaybackRequiresUserGesture = false
    webView.addJavascriptInterface(Bridge(), "DotAnyAndroid")
    // the media card's and the headset's buttons, handed to the page that plays (lib/app.js routes them)
    PlaybackService.send = { cmd, arg -> js("window.__dotanyMedia && window.__dotanyMedia('$cmd', $arg)") }
  }

  override fun onDestroy() {
    // the page and its song are gone with the activity: so is the media card
    PlaybackService.send = null
    PlaybackService.update(this, null)
    super.onDestroy()
  }

  private fun js(code: String) = runOnUiThread { web?.evaluateJavascript(code, null) }

  // a file opened with DotAny or shared to it: copied in, then the page is told
  private fun receive(intent: Intent?) {
    if (intent == null) return
    val uris = mutableListOf<Uri>()
    when (intent.action) {
      Intent.ACTION_VIEW -> intent.data?.let { uris.add(it) }
      Intent.ACTION_SEND -> stream(intent)?.let { uris.add(it) }
    }
    if (uris.isEmpty()) return
    // shared to, or opened with, the "Convert with DotAny" entry (the activity-alias .Convert): the file is only read,
    // so its copy goes into a hidden folder that is cleared after a day, and is never written back
    val convert = intent.component?.className?.endsWith(".Convert") == true
    intent.action = null
    if (convert) {
      Thread {
        copyIn(uris[0], ".convert")?.let { synchronized(converting) { converting.put(it) } }
        js("window.__dotanyConvert && window.__dotanyConvert()")
      }.start()
      return
    }
    // an app that lets DotAny write (the Files app usually does, chats usually don't) gets its file changed in place;
    // otherwise the copy stays in DotAny's own folder
    val canWrite = (intent.flags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0
    Thread {
      for (u in uris) copyIn(u)?.let {
        if (canWrite) setLink(it.getString("path"), u.toString())
        synchronized(pending) { pending.put(it) }
      }
      js("window.__dotanyIncoming && window.__dotanyIncoming()")
    }.start()
  }

  @Suppress("DEPRECATION")
  private fun stream(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra(Intent.EXTRA_STREAM)

  private fun home(): File = File(filesDir, "DotAny").apply { mkdirs() }

  // copies a document the system gave us into the app's folder; a name already there gets " (2)". The same file opened
  // again (same name, same bytes) is the copy made the first time, not a new one beside it
  private fun copyIn(uri: Uri, folder: String = "Inbox"): JSONObject? {
    val dir = File(home(), folder).apply { mkdirs() }
    val tmp = File(dir, ".incoming-" + System.nanoTime())
    return try {
      var name = "文件"
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0)
      }
      if (name == "文件") uri.lastPathSegment?.substringAfterLast('/')?.let { if (it.isNotBlank()) name = it }
      name = name.replace('/', '_').replace('\\', '_')
      if (name.isBlank() || name.all { it == '.' }) name = "文件"
      val input = contentResolver.openInputStream(uri) ?: return null
      input.use { i -> tmp.outputStream().use { i.copyTo(it) } }
      val dot = name.lastIndexOf('.')
      val stem = if (dot > 0) name.substring(0, dot) else name
      val ext = if (dot > 0) name.substring(dot) else ""
      var f = File(dir, name)
      var n = 2
      while (f.exists()) {
        if (sameBytes(f, tmp)) { tmp.delete(); return found(f) }
        f = File(dir, "$stem ($n)$ext"); n++
      }
      if (!tmp.renameTo(f)) { tmp.delete(); return null }
      found(f)
    } catch (e: Exception) { tmp.delete(); null }
  }

  private fun found(f: File): JSONObject =
    JSONObject().put("path", f.absolutePath).put("name", f.name).put("size", f.length()).put("from", "inbox")

  private fun sameBytes(a: File, b: File): Boolean {
    if (!a.isFile || a.length() != b.length()) return false
    a.inputStream().buffered().use { x ->
      b.inputStream().buffered().use { y ->
        val p = ByteArray(65536); val q = ByteArray(65536)
        while (true) {
          val n = x.readNBytesCompat(p); val m = y.readNBytesCompat(q)
          if (n != m) return false
          if (n <= 0) return true
          for (i in 0 until n) if (p[i] != q[i]) return false
        }
      }
    }
  }

  // fills the buffer as far as the stream allows (InputStream.readNBytes needs Android 13)
  private fun java.io.InputStream.readNBytesCompat(buf: ByteArray): Int {
    var got = 0
    while (got < buf.size) {
      val r = read(buf, got, buf.size - got)
      if (r < 0) break
      got += r
    }
    return got
  }

  private fun mimeOf(path: String): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(path.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

  inner class Bridge {
    @JavascriptInterface fun dir(): String = home().absolutePath

    @JavascriptInterface fun takeIncoming(): String = synchronized(pending) {
      val s = pending.toString()
      while (pending.length() > 0) pending.remove(0)
      s
    }

    @JavascriptInterface fun takeConvert(): String = synchronized(converting) {
      val s = converting.toString()
      while (converting.length() > 0) converting.remove(0)
      s
    }

    // an HTML file (written by a page, its pictures inside it) laid out on pages of the given size in points and written
    // as a PDF by the system's own printing, without the print dialog. The page hears back through __dotanyPrinted, with
    // the number of pages written, or 0
    @JavascriptInterface fun printPdf(html: String, out: String, width: Double, height: Double) = runOnUiThread {
      HtmlToPdf.write(this@MainActivity, File(html), File(out), width, height) { pages ->
        js("window.__dotanyPrinted && window.__dotanyPrinted($pages)")
      }
    }

    @JavascriptInterface fun pickFile() = runOnUiThread { pick.launch(arrayOf("*/*")) }

    @JavascriptInterface fun pickFolder() = runOnUiThread { pickTree.launch(null) }

    @JavascriptInterface fun folders(): String = folderList().toString()

    @JavascriptInterface fun removeFolder(uri: String) {
      val list = folderList(); val keep = JSONArray()
      for (i in 0 until list.length()) if (list.getJSONObject(i).getString("uri") != uri) keep.put(list.getJSONObject(i))
      prefs.edit().putString("folders", keep.toString()).apply()
      try { contentResolver.releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) } catch (e: Exception) { }
    }

    // lists the chosen folders off the page's thread and hands the files back to window.__dotanyListed
    @JavascriptInterface fun listFolders() {
      Thread {
        val out = JSONArray(); val list = folderList()
        for (i in 0 until list.length()) {
          val f = list.getJSONObject(i)
          listTree(Uri.parse(f.getString("uri")), out, f.optString("name"))
        }
        js("window.__dotanyListed && window.__dotanyListed($out)")
      }.start()
    }

    // a file in a chosen folder, opened: copied fresh into the app (the pages read plain paths), and remembered so that
    // what the page writes goes back into the folder's own file
    @JavascriptInterface fun openUri(uri: String, name: String): String {
      return try {
        val safe = name.replace('/', '_').replace('\\', '_')
        val dir = File(home(), "Linked/" + Integer.toHexString(uri.hashCode())).apply { mkdirs() }
        val f = File(dir, safe)
        contentResolver.openInputStream(Uri.parse(uri))?.use { input -> f.outputStream().use { input.copyTo(it) } }
        setLink(f.absolutePath, uri)
        JSONObject().put("path", f.absolutePath).put("name", f.name).put("size", f.length()).toString()
      } catch (e: Exception) { "null" }
    }

    // after the page wrote a copy, the same bytes go back to the document it came from; false when there is none or it refused
    @JavascriptInterface fun syncBack(path: String): Boolean {
      val uri = link(path) ?: return false
      return try {
        contentResolver.openOutputStream(Uri.parse(uri), "wt")?.use { out -> File(path).inputStream().use { it.copyTo(out) } }
        true
      } catch (e: Exception) { false }
    }

    @JavascriptInterface fun isLinked(path: String): Boolean = link(path) != null

    // the copy was renamed: rename the document too where the folder allows it, and keep the two tied
    @JavascriptInterface fun relink(oldPath: String, newPath: String, newName: String): Boolean {
      val uri = link(oldPath) ?: return true
      setLink(oldPath, null)
      return try {
        val renamed = DocumentsContract.renameDocument(contentResolver, Uri.parse(uri), newName)
        setLink(newPath, (renamed ?: Uri.parse(uri)).toString())
        renamed != null
      } catch (e: Exception) { setLink(newPath, uri); false }
    }

    @JavascriptInterface fun share(path: String) = runOnUiThread {
      try {
        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", File(path))
        val send = Intent(Intent.ACTION_SEND).setType(mimeOf(path)).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        startActivity(Intent.createChooser(send, null))
      } catch (e: Exception) { }
    }

    @JavascriptInterface fun saveTo(path: String, name: String) = runOnUiThread {
      saveFrom = path
      create.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mimeOf(name)).putExtra(Intent.EXTRA_TITLE, name))
    }

    // a picture into the phone's photo library (Pictures/DotAny); before Android 10 that needs a permission we don't ask for
    @JavascriptInterface fun saveToPhotos(path: String, name: String): Boolean {
      if (Build.VERSION.SDK_INT < 29) return false
      return try {
        val values = ContentValues().apply {
          put(MediaStore.Images.Media.DISPLAY_NAME, name)
          put(MediaStore.Images.Media.MIME_TYPE, mimeOf(name))
          put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/DotAny")
        }
        val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
        contentResolver.openOutputStream(uri)?.use { out -> File(path).inputStream().use { it.copyTo(out) } }
        true
      } catch (e: Exception) { false }
    }

    // the family's tik on the phone: a light tap of the motor
    @JavascriptInterface fun haptic() = runOnUiThread {
      web?.performHapticFeedback(if (Build.VERSION.SDK_INT >= 27) HapticFeedbackConstants.KEYBOARD_TAP else HapticFeedbackConstants.VIRTUAL_KEY)
    }

    // the system bars take the page's ground colour, with dark or light icons to match; so does the web view itself,
    // which is what shows between one page and the next (white unless told)
    @JavascriptInterface fun setBars(hex: String, dark: Boolean) = runOnUiThread {
      try {
        window.decorView.setBackgroundColor(Color.parseColor(hex))
        web?.setBackgroundColor(Color.parseColor(hex))
        val c = WindowCompat.getInsetsController(window, window.decorView)
        c.isAppearanceLightStatusBars = !dark
        c.isAppearanceLightNavigationBars = !dark
      } catch (e: Exception) { }
    }

    @JavascriptInterface fun quit() = runOnUiThread { moveTaskToBack(true) }

    // what the audio page plays (title, artist, album, path, playing, duration, position, rate, lone), or "" once nothing
    // does: the system's media card and the service that keeps the song playing in the background follow it
    @JavascriptInterface fun media(json: String) {
      val info = if (json.isEmpty()) null else try { JSONObject(json) } catch (e: Exception) { null }
      PlaybackService.update(this@MainActivity, info)
    }

    // the phone's media volume, from 0 to 1: a slide on a film's right half turns it, as the players do. It is set without
    // the system's volume panel, for the page shows its own
    private val audio by lazy { getSystemService(AUDIO_SERVICE) as AudioManager }
    @JavascriptInterface fun mediaVolume(): Double {
      val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
      return if (max > 0) audio.getStreamVolume(AudioManager.STREAM_MUSIC).toDouble() / max else 1.0
    }
    @JavascriptInterface fun setMediaVolume(v: Double) {
      val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
      try { audio.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(v.coerceIn(0.0, 1.0) * max).toInt(), 0) } catch (e: Exception) { }
    }

    // full screen in a film turns the phone on its side, as the players do; "auto" gives it back to the sensor
    @JavascriptInterface fun setOrientation(o: String) = runOnUiThread {
      requestedOrientation = when (o) {
        "landscape" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        "portrait" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
        else -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      }
    }
  }
}
