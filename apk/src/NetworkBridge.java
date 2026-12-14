package com.qingliao.app;

import android.app.Activity;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;

public class NetworkBridge {
    private final Activity activity;
    public static final String PUBLIC_URL = "https://gossip-anime-vessel.ngrok-free.dev/";

    NetworkBridge(Activity a) { this.activity = a; }

    @JavascriptInterface
    public String getServerUrl() {
        SharedPreferences sp = activity.getSharedPreferences("qingliao", Activity.MODE_PRIVATE);
        return sp.getString("server_url", PUBLIC_URL);
    }

    @JavascriptInterface
    public String getPublicUrl() { return PUBLIC_URL; }

    @JavascriptInterface
    public void setServerUrl(String url) {
        SharedPreferences sp = activity.getSharedPreferences("qingliao", Activity.MODE_PRIVATE);
        sp.edit().putString("server_url", url == null || url.trim().isEmpty() ? PUBLIC_URL : url.trim()).apply();
    }

    @JavascriptInterface
    public void reload() {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (activity instanceof MainActivity) ((MainActivity) activity).reloadPage();
            }
        });
    }

    @JavascriptInterface
    public String getLocalIp() {
        try {
            java.util.Enumeration<java.net.NetworkInterface> nis = java.net.NetworkInterface.getNetworkInterfaces();
            while (nis.hasMoreElements()) {
                java.net.NetworkInterface ni = nis.nextElement();
                java.util.Enumeration<java.net.InetAddress> ips = ni.getInetAddresses();
                while (ips.hasMoreElements()) {
                    java.net.InetAddress ip = ips.nextElement();
                    if (!ip.isLoopbackAddress() && ip instanceof java.net.Inet4Address && ip.isSiteLocalAddress()) {
                        return ip.getHostAddress();
                    }
                }
            }
        } catch (Exception e) {}
        return "";
    }
}
