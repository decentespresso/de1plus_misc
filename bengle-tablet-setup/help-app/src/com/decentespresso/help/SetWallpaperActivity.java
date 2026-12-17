package com.decentespresso.help;

import android.app.Activity;
import android.app.WallpaperManager;
import android.os.Bundle;
import android.util.Log;
import java.io.InputStream;

/**
 * Sets assets/wallpaper.png as the home (and, with --ez lock true, lock) screen wallpaper.
 * Started only by the setup script:  adb shell am start -W -n com.decentespresso.help/.SetWallpaperActivity
 * Result is logged under tag DecentHelp ("wallpaper set" or "wallpaper failed").
 */
public class SetWallpaperActivity extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        boolean lock = getIntent().getBooleanExtra("lock", false);
        int which = WallpaperManager.FLAG_SYSTEM | (lock ? WallpaperManager.FLAG_LOCK : 0);
        try (InputStream in = getAssets().open("wallpaper.png")) {
            WallpaperManager.getInstance(this).setStream(in, null, true, which);
            Log.i("DecentHelp", "wallpaper set (lock=" + lock + ")");
        } catch (Exception e) {
            Log.e("DecentHelp", "wallpaper failed", e);
        }
        finish();
    }
}
