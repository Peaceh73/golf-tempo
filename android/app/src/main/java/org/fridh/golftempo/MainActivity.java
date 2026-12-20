package org.fridh.golftempo;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onStart() {
        super.onStart();
        // Keep the fixed mobile layout regardless of the system font size setting.
        getBridge().getWebView().getSettings().setTextZoom(100);
    }
}
