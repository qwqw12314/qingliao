package com.qingliao.app;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.webkit.JavascriptInterface;

import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

public class BluetoothBridge {
    private static final UUID APP_UUID = UUID.fromString("a1b2c3d4-e5f6-4789-9abc-def012345678");
    private static final String NAME = "QingLiaoBT";
    private final Activity activity;
    private BluetoothAdapter adapter;
    private AcceptThread acceptThread;
    private ConnectThread connectThread;
    private ConnectedThread connectedThread;
    private String callback = "";

    BluetoothBridge(Activity a) {
        this.activity = a;
        adapter = BluetoothAdapter.getDefaultAdapter();
    }

    @JavascriptInterface
    public boolean isSupported() { return adapter != null; }

    @JavascriptInterface
    public boolean isEnabled() { return adapter != null && adapter.isEnabled(); }

    // 主动申请蓝牙/位置权限（安卓12用新权限，安卓11及以下用位置权限）
    @JavascriptInterface
    public void requestPerms() {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    if (Build.VERSION.SDK_INT >= 31) {
                        if (activity.checkSelfPermission("android.permission.BLUETOOTH_CONNECT") != PackageManager.PERMISSION_GRANTED
                            || activity.checkSelfPermission("android.permission.BLUETOOTH_SCAN") != PackageManager.PERMISSION_GRANTED) {
                            activity.requestPermissions(new String[]{
                                "android.permission.BLUETOOTH_CONNECT",
                                "android.permission.BLUETOOTH_SCAN",
                                "android.permission.ACCESS_FINE_LOCATION"
                            }, 301);
                        }
                    } else {
                        if (activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                            activity.requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION}, 303);
                        }
                    }
                } catch (Exception e) {}
            }
        });
    }

    @JavascriptInterface
    public boolean hasPerm() {
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                return activity.checkSelfPermission("android.permission.BLUETOOTH_CONNECT") == PackageManager.PERMISSION_GRANTED;
            }
            return activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public void enable() {
        requestPerms(); // 无论蓝牙开关状态，先申请权限
        if (adapter == null) return;
        if (!adapter.isEnabled()) {
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try { activity.startActivityForResult(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), 302); } catch (Exception e) {}
                }
            });
        }
    }

    @JavascriptInterface
    public String listPaired() {
        List<String> out = new ArrayList<>();
        try {
            if (adapter == null || !hasPerm()) return "";
            Set<BluetoothDevice> paired = adapter.getBondedDevices();
            for (BluetoothDevice d : paired) out.add(d.getName() + "|" + d.getAddress());
        } catch (Exception e) { return ""; }
        return String.join(";", out);
    }

    @JavascriptInterface
    public void listen() {
        if (adapter == null || !hasPerm()) return;
        cancelThreads();
        try {
            acceptThread = new AcceptThread();
            acceptThread.start();
        } catch (Exception e) {}
    }

    @JavascriptInterface
    public void connect(String address) {
        if (adapter == null || !hasPerm()) return;
        cancelThreads();
        try {
            BluetoothDevice d = adapter.getRemoteDevice(address);
            connectThread = new ConnectThread(d);
            connectThread.start();
        } catch (Exception e) {}
    }

    @JavascriptInterface
    public void send(String message) {
        if (connectedThread != null) connectedThread.write(message);
    }

    @JavascriptInterface
    public void setCallback(String jsCallback) { this.callback = jsCallback; }

    private void fire(String type, String data) {
        if (callback == null || callback.isEmpty()) return;
        final String js = callback + "(" + quote(type) + "," + quote(data) + ")";
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                try { ((MainActivity) activity).evalJs(js); } catch (Exception e) {}
            }
        });
    }
    private static String quote(String s) {
        if (s == null) s = "";
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\"";
    }

    private void cancelThreads() {
        try { if (acceptThread != null) acceptThread.cancel(); } catch (Exception e) {}
        try { if (connectThread != null) connectThread.cancel(); } catch (Exception e) {}
        try { if (connectedThread != null) connectedThread.cancel(); } catch (Exception e) {}
        acceptThread = null; connectThread = null; connectedThread = null;
    }

    private void connected(final BluetoothSocket socket) {
        try {
            cancelThreads();
            connectedThread = new ConnectedThread(socket);
            connectedThread.start();
            fire("connected", "ok");
        } catch (Exception e) { fire("error", "handshake failed"); }
    }

    private class AcceptThread extends Thread {
        private BluetoothServerSocket server;
        AcceptThread() throws Exception { server = adapter.listenUsingRfcommWithServiceRecord(NAME, APP_UUID); }
        public void run() {
            try {
                BluetoothSocket s = server.accept();
                if (s != null) connected(s);
            } catch (Exception e) { fire("error", "accept failed"); }
        }
        void cancel() { try { server.close(); } catch (Exception e) {} }
    }

    private class ConnectThread extends Thread {
        private final BluetoothDevice device;
        private BluetoothSocket socket;
        ConnectThread(BluetoothDevice d) { device = d; }
        public void run() {
            try {
                socket = device.createRfcommSocketToServiceRecord(APP_UUID);
                adapter.cancelDiscovery();
                socket.connect();
                connected(socket);
            } catch (Exception e) { fire("error", "connect failed"); }
        }
        void cancel() { try { socket.close(); } catch (Exception e) {} }
    }

    private class ConnectedThread extends Thread {
        private final BluetoothSocket socket;
        private final InputStream in;
        private final OutputStream out;
        ConnectedThread(BluetoothSocket s) throws Exception { socket = s; in = s.getInputStream(); out = s.getOutputStream(); }
        public void run() {
            byte[] buf = new byte[8192];
            try {
                int n;
                while ((n = in.read(buf)) != -1) {
                    String msg = new String(buf, 0, n, StandardCharsets.UTF_8);
                    fire("message", msg);
                }
            } catch (Exception e) { fire("disconnected", "peer lost"); }
        }
        void write(String s) { try { out.write(s.getBytes(StandardCharsets.UTF_8)); out.flush(); } catch (Exception e) {} }
        void cancel() { try { socket.close(); } catch (Exception e) {} }
    }
}
