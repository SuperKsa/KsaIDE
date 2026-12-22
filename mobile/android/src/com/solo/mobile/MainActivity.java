package com.solo.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Log;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * 原生壳：WebView 承载内置页面（与桌面 /m 同一份 UI），只补浏览器做不到的三件事
 * —— UDP 局域网发现、系统通知、语音识别。
 */
public class MainActivity extends Activity {
  private static final String tag = "SoloMobile";
  private static final String channelId = "solo-events";
  private static final int notificationIdBase = 100;

  private WebView webView;
  private SpeechRecognizer recognizer;
  private NotificationManager notificationManager;
  private int notificationSeq = 0;

  private volatile String discoveredJson = "[]";
  private volatile boolean scanning = false;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final Runnable scanTick = new Runnable() {
    @Override public void run() {
      ensureScan();
      handler.postDelayed(this, 3000);
    }
  };

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);

    Window window = getWindow();
    window.setStatusBarColor(Color.parseColor("#141519"));
    window.setNavigationBarColor(Color.parseColor("#141519"));

    notificationManager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationChannel channel = new NotificationChannel(channelId, "任务通知", NotificationManager.IMPORTANCE_DEFAULT);
      notificationManager.createNotificationChannel(channel);
    }
    requestPermission(Manifest.permission.RECORD_AUDIO);
    if (Build.VERSION.SDK_INT >= 33) requestPermission("android.permission.POST_NOTIFICATIONS");

    webView = new WebView(this);
    WebSettings settings = webView.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setDatabaseEnabled(true);
    settings.setMediaPlaybackRequiresUserGesture(false);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
    settings.setAllowFileAccess(true);
    settings.setAllowContentAccess(true);
    settings.setAllowUniversalAccessFromFileURLs(true);
    settings.setAllowFileAccessFromFileURLs(true);
    settings.setCacheMode(WebSettings.LOAD_NO_CACHE);

    webView.setWebViewClient(new WebViewClient());
    webView.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onConsoleMessage(ConsoleMessage message) {
        Log.i(tag, message.message());
        return true;
      }
    });
    webView.addJavascriptInterface(new Bridge(), "SoloNative");
    setContentView(webView);
    webView.loadUrl("file:///android_asset/www/index.html");
  }

  private void requestPermission(String permission) {
    if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(new String[] { permission }, 1);
    }
  }

  @Override protected void onResume() {
    super.onResume();
    handler.post(scanTick);
  }

  @Override protected void onPause() {
    super.onPause();
    handler.removeCallbacks(scanTick);
  }

  @Override public void onBackPressed() {
    if (webView.canGoBack()) webView.goBack();
    else super.onBackPressed();
  }

  @Override protected void onDestroy() {
    if (recognizer != null) recognizer.destroy();
    super.onDestroy();
  }

  /** 后台扫描（probe 广播 + 收集回包）：JS 侧读缓存，不在 UI/JS 线程阻塞等待。 */
  private void ensureScan() {
    if (scanning) return;
    scanning = true;
    new Thread(new Runnable() {
      @Override public void run() {
        try {
          List<SoloDiscovery.Device> devices = SoloDiscovery.scan(1200);
          discoveredJson = SoloDiscovery.toJson(devices);
        } catch (Exception error) {
          Log.w(tag, "discovery failed: " + error.getMessage());
        } finally {
          scanning = false;
        }
      }
    }).start();
  }

  private void emitVoice(String text, String error) {
    String script = error == null
      ? String.format(Locale.US, "window.soloMobile.onVoice(%s, null)", SoloDiscovery.quote(text))
      : String.format(Locale.US, "window.soloMobile.onVoice('', %s)", SoloDiscovery.quote(error));
    runOnUiThread(() -> webView.evaluateJavascript(script, null));
  }

  private void startRecognition() {
    if (!SpeechRecognizer.isRecognitionAvailable(this)) {
      emitVoice("", "本机没有可用的语音识别服务");
      return;
    }
    if (recognizer == null) {
      recognizer = SpeechRecognizer.createSpeechRecognizer(this);
      recognizer.setRecognitionListener(new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) { }
        @Override public void onBeginningOfSpeech() { }
        @Override public void onRmsChanged(float rms) { }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEndOfSpeech() { }
        @Override public void onError(int code) { emitVoice("", "语音识别失败（" + code + "）"); }
        @Override public void onResults(Bundle results) {
          ArrayList<String> texts = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
          emitVoice(texts != null && !texts.isEmpty() ? texts.get(0) : "", null);
        }
        @Override public void onPartialResults(Bundle partial) { }
        @Override public void onEvent(int type, Bundle params) { }
      });
    }
    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
    recognizer.startListening(intent);
  }

  private void postNotification(String title, String body) {
    Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
      ? new Notification.Builder(this, channelId)
      : new Notification.Builder(this);
    builder.setContentTitle(title)
      .setContentText(body)
      .setSmallIcon(android.R.drawable.stat_notify_sync)
      .setAutoCancel(true);
    notificationManager.notify(notificationIdBase + (notificationSeq += 1), builder.build());
  }

  /** 暴露给页面的原生能力：window.SoloNative.* */
  public class Bridge {
    @JavascriptInterface public String discover() {
      ensureScan();
      return discoveredJson;
    }

    @JavascriptInterface public void notify(String title, String body) {
      postNotification(title, body);
    }

    @JavascriptInterface public void startVoice() {
      runOnUiThread(() -> startRecognition());
    }

    @JavascriptInterface public String hostName() {
      return Build.MODEL;
    }

    @JavascriptInterface public String version() {
      try {
        return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
      } catch (Exception error) {
        return "";
      }
    }
  }
}
