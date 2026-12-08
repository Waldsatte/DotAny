package com.dotany.app

import android.content.Context
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.PdfPrint
import android.print.PrintAttributes
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.File

// A page's document as a PDF: the HTML file is loaded into a web view of its own, never shown, and handed to the
// system's printing, which lays it out on pages and writes the PDF as "Save as PDF" in the print dialog does. Sizes are
// in points (1/72 inch). Margins are the HTML's own (CSS @page): with margins in the print settings the web view's
// adapter lays the pages out and then never finishes writing them. Runs on the main thread; `done` gets the number of
// pages written, or 0; a write that has not finished in a minute counts as failed.
object HtmlToPdf {
  // the web views at work: nothing else holds them until they are done
  private val busy = mutableSetOf<WebView>()
  private val main = Handler(Looper.getMainLooper())

  private const val LIMIT_MS = 60_000L

  fun write(ctx: Context, html: File, out: File, width: Double, height: Double, done: (Int) -> Unit) {
    val web = WebView(ctx)
    busy.add(web)
    // the HTML and its pictures are the app's own files; nothing in it runs
    web.settings.allowFileAccess = true
    web.settings.javaScriptEnabled = false
    var started = false
    var ended = false
    val finish = { pages: Int ->
      if (!ended) {
        ended = true
        busy.remove(web)
        web.destroy()
        if (pages == 0) out.delete()
        done(pages)
      }
    }
    main.postDelayed({ finish(0) }, LIMIT_MS)
    web.webViewClient = object : WebViewClient() {
      override fun onPageFinished(view: WebView, url: String?) {
        if (started) return
        started = true
        // a moment for the pictures to be decoded before the pages are laid out
        main.postDelayed({
          if (ended) return@postDelayed
          val mils = { pt: Double -> Math.round(pt * 1000 / 72).toInt() }
          val attrs = PrintAttributes.Builder()
            .setMediaSize(PrintAttributes.MediaSize("dotany", "DotAny", mils(width), mils(height)))
            .setResolution(PrintAttributes.Resolution("pdf", "pdf", 600, 600))
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
            .build()
          out.parentFile?.mkdirs()
          PdfPrint.write(view.createPrintDocumentAdapter(out.name), attrs, out) { ok -> finish(if (ok) pagesOf(out) else 0) }
        }, 300)
      }
    }
    web.loadUrl(Uri.fromFile(html).toString())
  }

  private fun pagesOf(f: File): Int = try {
    val fd = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    val r = PdfRenderer(fd)
    val n = r.pageCount
    r.close()
    fd.close()
    n
  } catch (e: Exception) { 0 }
}
