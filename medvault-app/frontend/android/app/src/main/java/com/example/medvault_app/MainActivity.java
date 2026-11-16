package com.example.medvault_app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeFileSaverPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
