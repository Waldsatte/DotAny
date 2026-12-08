package android.print

import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import java.io.File

// Drives a PrintDocumentAdapter without the print dialog and keeps the PDF it writes. The adapter answers through
// LayoutResultCallback and WriteResultCallback, whose constructors the SDK keeps package-private; a class in their own
// package can make them. Called on the main thread; `done` is called once, with whether the file was written.
object PdfPrint {
  fun write(adapter: PrintDocumentAdapter, attrs: PrintAttributes, out: File, done: (Boolean) -> Unit) {
    var told = false
    val tell = { ok: Boolean -> if (!told) { told = true; done(ok) } }
    try {
      adapter.onStart()
      adapter.onLayout(null, attrs, CancellationSignal(), object : PrintDocumentAdapter.LayoutResultCallback() {
        override fun onLayoutFinished(info: PrintDocumentInfo?, changed: Boolean) {
          val fd = try {
            ParcelFileDescriptor.open(out, ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE or ParcelFileDescriptor.MODE_READ_WRITE)
          } catch (e: Exception) { adapter.onFinish(); tell(false); return }
          adapter.onWrite(arrayOf(PageRange.ALL_PAGES), fd, CancellationSignal(), object : PrintDocumentAdapter.WriteResultCallback() {
            override fun onWriteFinished(pages: Array<PageRange>?) = finish(true)
            override fun onWriteFailed(error: CharSequence?) = finish(false)
            override fun onWriteCancelled() = finish(false)
            private fun finish(ok: Boolean) {
              try { fd.close() } catch (e: Exception) { }
              adapter.onFinish()
              tell(ok)
            }
          })
        }
        override fun onLayoutFailed(error: CharSequence?) { adapter.onFinish(); tell(false) }
        override fun onLayoutCancelled() { adapter.onFinish(); tell(false) }
      }, null)
    } catch (t: Throwable) {
      // a system whose printing refuses to be driven this way: no PDF, and the page says it could not be made
      tell(false)
    }
  }
}
