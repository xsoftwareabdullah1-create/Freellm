package com.freellm.app;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private EditText gatewayInput;
    private EditText keyInput;
    private EditText promptInput;
    private TextView status;
    private TextView chatOutput;
    private LinearLayout modelList;
    private Spinner modelSpinner;
    private final ArrayList<String> modelIds = new ArrayList<>();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_main);
        gatewayInput = findViewById(R.id.gatewayUrl);
        keyInput = findViewById(R.id.apiKey);
        status = findViewById(R.id.status);
        modelList = findViewById(R.id.modelList);
        modelSpinner = findViewById(R.id.modelSpinner);
        promptInput = findViewById(R.id.promptInput);
        chatOutput = findViewById(R.id.chatOutput);
        Button connect = findViewById(R.id.connectButton);
        Button send = findViewById(R.id.sendButton);
        connect.setOnClickListener(v -> loadModels());
        send.setOnClickListener(v -> sendMessage());
    }

    private String gateway() {
        return gatewayInput.getText().toString().trim().replaceAll("/+$", "");
    }

    private String apiKey() {
        return keyInput.getText().toString().trim();
    }

    private void loadModels() {
        final String base = gateway();
        final String token = apiKey();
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
                String response = readResponse(connection, code);
                if (code < 200 || code >= 300) throw new Exception("Gateway returned HTTP " + code);
                JSONObject root = new JSONObject(response);
                JSONArray data = root.optJSONArray("data");
                ArrayList<String> ids = new ArrayList<>();
                if (data != null) {
                    for (int i = 0; i < data.length(); i++) {
                        JSONObject item = data.optJSONObject(i);
                        if (item != null) ids.add(item.optString("id", ""));
                    }
                }
                runOnUiThread(() -> {
                    modelIds.clear();
                    modelIds.addAll(ids);
                    ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, modelIds);
                    adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
                    modelSpinner.setAdapter(adapter);
                    modelList.removeAllViews();
                    for (String id : ids) addModel(id);
                    status.setText("Connected · " + ids.size() + " models");
                });
            } catch (Exception error) {
                runOnUiThread(() -> status.setText("Connection failed: " + error.getMessage()));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private void sendMessage() {
        final String base = gateway();
        final String token = apiKey();
        final String prompt = promptInput.getText().toString().trim();
        final int selected = modelSpinner.getSelectedItemPosition();
        if (!base.startsWith("https://") || token.isEmpty() || selected < 0 || selected >= modelIds.size() || prompt.isEmpty()) {
            status.setText("Connect the gateway, select a model and enter a message.");
            return;
        }
        final String model = modelIds.get(selected);
        status.setText("Waiting for model response…");
        chatOutput.setText("");
        executor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(base + "/v1/chat/completions").openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(65000);
                connection.setDoOutput(true);
                connection.setRequestProperty("Authorization", "Bearer " + token);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                JSONObject message = new JSONObject();
                message.put("role", "user");
                message.put("content", prompt);
                JSONArray messages = new JSONArray();
                messages.put(message);
                JSONObject body = new JSONObject();
                body.put("model", model);
                body.put("messages", messages);
                body.put("stream", false);
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(payload);
                }
                int code = connection.getResponseCode();
                String response = readResponse(connection, code);
                if (code < 200 || code >= 300) throw new Exception("Gateway returned HTTP " + code + ": " + response);
                JSONObject root = new JSONObject(response);
                JSONArray choices = root.optJSONArray("choices");
                String answer = "No text response returned.";
                if (choices != null && choices.length() > 0) {
                    JSONObject choice = choices.optJSONObject(0);
                    JSONObject resultMessage = choice == null ? null : choice.optJSONObject("message");
                    if (resultMessage != null) answer = resultMessage.optString("content", answer);
                }
                final String finalAnswer = answer;
                final int used = root.optJSONObject("usage") == null ? 0 : root.optJSONObject("usage").optInt("total_tokens", 0);
                runOnUiThread(() -> {
                    chatOutput.setText(finalAnswer);
                    status.setText("Completed · " + used + " tokens");
                });
            } catch (Exception error) {
                runOnUiThread(() -> status.setText("Request failed: " + error.getMessage()));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private String readResponse(HttpURLConnection connection, int code) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(
            code >= 200 && code < 300 ? connection.getInputStream() : connection.getErrorStream(),
            StandardCharsets.UTF_8));
        StringBuilder response = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) response.append(line);
        reader.close();
        return response.toString();
    }

    private void addModel(String name) {
        TextView item = new TextView(this);
        item.setText(name);
        item.setTextSize(14);
        item.setTextColor(0xFF52627A);
        item.setPadding(8, 6, 8, 6);
        modelList.addView(item);
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }
}
