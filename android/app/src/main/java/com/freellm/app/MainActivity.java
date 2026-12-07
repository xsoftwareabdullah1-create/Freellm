package com.freellm.app;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private EditText gatewayInput;
    private EditText keyInput;
    private TextView status;
    private LinearLayout modelList;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_main);
        gatewayInput = findViewById(R.id.gatewayUrl);
        keyInput = findViewById(R.id.apiKey);
        status = findViewById(R.id.status);
        modelList = findViewById(R.id.modelList);
        Button connect = findViewById(R.id.connectButton);
        connect.setOnClickListener(v -> loadModels());
    }

    private void loadModels() {
        final String base = gatewayInput.getText().toString().trim().replaceAll("/+$", "");
        final String token = keyInput.getText().toString().trim();
        if (!base.startsWith("https://") || token.isEmpty()) {
            status.setText("Enter an HTTPS gateway URL and API key.");
            return;
        }
        status.setText("Connecting…");
        executor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(base + "/v1/models").openConnection();
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(12000);
                connection.setReadTimeout(20000);
                connection.setRequestProperty("Authorization", "Bearer " + token);
                int code = connection.getResponseCode();
                BufferedReader reader = new BufferedReader(new InputStreamReader(
                    code >= 200 && code < 300 ? connection.getInputStream() : connection.getErrorStream()));
                StringBuilder response = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) response.append(line);
                reader.close();
                if (code < 200 || code >= 300) throw new Exception("Gateway returned HTTP " + code);
                JSONObject root = new JSONObject(response.toString());
                JSONArray data = root.optJSONArray("data");
                runOnUiThread(() -> {
                    modelList.removeAllViews();
                    if (data == null || data.length() == 0) {
                        addModel("No models configured yet.");
                    } else {
                        for (int i = 0; i < data.length(); i++) {
                            addModel(data.optJSONObject(i).optString("id", "Unknown model"));
                        }
                    }
                    status.setText("Connected · " + (data == null ? 0 : data.length()) + " models");
                });
            } catch (Exception error) {
                runOnUiThread(() -> status.setText("Connection failed: " + error.getMessage()));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private void addModel(String name) {
        TextView item = new TextView(this);
        item.setText(name);
        item.setTextSize(15);
        item.setTextColor(0xFF18243A);
        item.setPadding(18, 14, 18, 14);
        modelList.addView(item);
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }
}
