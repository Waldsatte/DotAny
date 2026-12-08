package com.dotany.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.MediaMetadataRetriever
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import org.json.JSONObject

// What the audio page plays, told to the system: a media session (lock screen, the notification shade's media card,
// headset and Bluetooth buttons) and a foreground service, which keeps the app running while the song plays with the
// app in the background or the screen off. The page itself plays the sound, in the web view's <audio>; Android's web
// view does not hand the page's navigator.mediaSession to the system, so the page tells this service instead (`update`),
// and the system's buttons go back to the page through `send`.
//
// The service runs in the foreground only while the song plays. Paused, it steps back: its card stays and can be swiped
// away, and the system may end the app as it ends any app in the background.
class PlaybackService : Service() {
  companion object {
    private const val CHANNEL = "playing"
    private const val ID = 1
    private const val ACT_PREV = "com.dotany.app.PREV"
    private const val ACT_TOGGLE = "com.dotany.app.TOGGLE"
    private const val ACT_NEXT = "com.dotany.app.NEXT"
    private const val ACT_GONE = "com.dotany.app.GONE"

    // hands a button of the system to the page: play, pause, toggle, next, prev, or seek with the second to go to
    @Volatile var send: ((String, Double) -> Unit)? = null
    private var now: JSONObject? = null
    private var me: PlaybackService? = null
    private val main = Handler(Looper.getMainLooper())

    // the page's word: what plays and how far it has got, or null once nothing does. Called from the web view's bridge
    // thread; everything here happens on the main thread
    fun update(ctx: Context, info: JSONObject?) = main.post {
      now = info
      val s = me
      when {
        info == null -> ctx.stopService(Intent(ctx, PlaybackService::class.java))
        s != null -> s.apply()
        // only a song that plays brings the service up: the system lets an app start one only while it is on screen,
        // which it is when the page starts playing
        info.optBoolean("playing") -> try {
          if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(Intent(ctx, PlaybackService::class.java))
          else ctx.startService(Intent(ctx, PlaybackService::class.java))
        } catch (e: Exception) { }
        else -> {}
      }
    }
  }

  private var session: MediaSession? = null
  private var art: Bitmap? = null
  private var artFor: String? = null
  private var front = false
  private var noisy = false

  // headphones pulled out or a Bluetooth headset gone: the song pauses rather than play on out of the speaker
  private val unplugged = object : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) { if (i.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) send?.invoke("pause", 0.0) }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    me = this
    if (Build.VERSION.SDK_INT >= 26) {
      val ch = NotificationChannel(CHANNEL, "正在播放", NotificationManager.IMPORTANCE_LOW)
      ch.setShowBadge(false)
      getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }
    session = MediaSession(this, "DotAny").apply {
      setCallback(object : MediaSession.Callback() {
        override fun onPlay() { send?.invoke("play", 0.0) }
        override fun onPause() { send?.invoke("pause", 0.0) }
        override fun onStop() { send?.invoke("pause", 0.0) }
        override fun onSkipToNext() { send?.invoke("next", 0.0) }
        override fun onSkipToPrevious() { send?.invoke("prev", 0.0) }
        override fun onSeekTo(pos: Long) { send?.invoke("seek", pos / 1000.0) }
      })
      // needed before Android 8 for the headset's and Bluetooth buttons to reach the callback; always on since
      @Suppress("DEPRECATION")
      setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
      setSessionActivity(openApp())
      isActive = true
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACT_PREV -> send?.invoke("prev", 0.0)
      ACT_TOGGLE -> send?.invoke("toggle", 0.0)
      ACT_NEXT -> send?.invoke("next", 0.0)
      ACT_GONE -> if (now?.optBoolean("playing") != true) { stopSelf(); return START_NOT_STICKY }
      // started by update: a service started this way must come to the foreground at once, even if the song paused
      // on the way
      else -> { goFront(); apply() }
    }
    return START_NOT_STICKY
  }

  // the app swiped away from the recent apps: the page is gone, so is its song
  override fun onTaskRemoved(rootIntent: Intent?) { stopSelf() }

  override fun onDestroy() {
    if (noisy) { try { unregisterReceiver(unplugged) } catch (e: Exception) { } }
    session?.release(); session = null
    if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
    getSystemService(NotificationManager::class.java).cancel(ID)
    if (me === this) me = null
    super.onDestroy()
  }

  private fun apply() {
    val info = now ?: return
    val s = session ?: return
    val playing = info.optBoolean("playing")
    val lone = info.optBoolean("lone")
    val path = info.optString("path")
    if (path != artFor) { artFor = path; art = null; readArt(path) }

    val md = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, info.optString("title"))
      .putString(MediaMetadata.METADATA_KEY_ARTIST, info.optString("artist"))
      .putString(MediaMetadata.METADATA_KEY_ALBUM, info.optString("album"))
      .putLong(MediaMetadata.METADATA_KEY_DURATION, (info.optDouble("duration", 0.0) * 1000).toLong())
    art?.let { md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
    s.setMetadata(md.build())

    var actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
      PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_STOP
    if (!lone) actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS
    s.setPlaybackState(PlaybackState.Builder()
      .setActions(actions)
      .setState(
        if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
        (info.optDouble("position", 0.0) * 1000).toLong(),
        if (playing) info.optDouble("rate", 1.0).toFloat() else 0f,
        SystemClock.elapsedRealtime(),
      ).build())

    val n = card(info, playing, lone)
    if (playing) {
      goFront(n)
      if (!noisy) { ContextCompat.registerReceiver(this, unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED); noisy = true }
    } else {
      if (front) {
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_DETACH) else @Suppress("DEPRECATION") stopForeground(false)
        front = false
      }
      getSystemService(NotificationManager::class.java).notify(ID, n)
      if (noisy) { try { unregisterReceiver(unplugged) } catch (e: Exception) { }; noisy = false }
    }
  }

  private fun goFront(n: Notification = card(now ?: JSONObject(), true, true)) {
    try {
      if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      else startForeground(ID, n)
      front = true
    } catch (e: Exception) {
      // refused (the app was not allowed to come to the foreground just then): the card is shown all the same
      getSystemService(NotificationManager::class.java).notify(ID, n)
    }
  }

  // the media card: since Android 13 the system draws it from the session; before that, from these buttons
  private fun card(info: JSONObject, playing: Boolean, lone: Boolean): Notification {
    val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
    b.setSmallIcon(R.drawable.ic_stat_music)
      .setContentTitle(info.optString("title"))
      .setContentText(info.optString("artist").ifEmpty { info.optString("album") })
      .setContentIntent(openApp())
      .setDeleteIntent(self(ACT_GONE))
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setShowWhen(false)
      .setOngoing(playing)
    art?.let { b.setLargeIcon(it) }
    val style = Notification.MediaStyle().setMediaSession(session?.sessionToken)
    if (lone) {
      b.addAction(button(if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play, if (playing) "暂停" else "播放", ACT_TOGGLE))
      style.setShowActionsInCompactView(0)
    } else {
      b.addAction(button(android.R.drawable.ic_media_previous, "上一首", ACT_PREV))
      b.addAction(button(if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play, if (playing) "暂停" else "播放", ACT_TOGGLE))
      b.addAction(button(android.R.drawable.ic_media_next, "下一首", ACT_NEXT))
      style.setShowActionsInCompactView(0, 1, 2)
    }
    b.setStyle(style)
    return b.build()
  }

  @Suppress("DEPRECATION")
  private fun button(icon: Int, label: String, action: String) = Notification.Action.Builder(icon, label, self(action)).build()

  private fun self(action: String): PendingIntent =
    PendingIntent.getService(this, action.hashCode(), Intent(this, PlaybackService::class.java).setAction(action),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun openApp(): PendingIntent =
    PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  // the cover from the file's own tags, read off the main thread and made small enough for the card
  private fun readArt(path: String) {
    if (path.isEmpty()) return
    Thread {
      val bmp = try {
        val r = MediaMetadataRetriever()
        try {
          r.setDataSource(path)
          r.embeddedPicture?.let { bytes ->
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
            var k = 1
            while (o.outWidth / (k * 2) >= 512 && o.outHeight / (k * 2) >= 512) k *= 2
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = k })
          }
        } finally { r.release() }
      } catch (e: Exception) { null }
      main.post { if (artFor == path && bmp != null) { art = bmp; apply() } }
    }.start()
  }
}
