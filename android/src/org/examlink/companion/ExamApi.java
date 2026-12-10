package org.examlink.companion;

import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class ExamApi {
    static final class Rejected extends IOException {
        final int status;
        Rejected(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    private final Pairing pairing;
    private final String credential;

    ExamApi(Pairing pairing, String credential) {
        this.pairing = pairing;
        this.credential = credential;
    }

    JSONObject post(String route, JSONObject data) throws Exception {
        URL url = new URL(pairing.origin + "/api/companion/" + route);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(3500);
            connection.setReadTimeout(4000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + credential);
            connection.setDoOutput(true);
            byte[] body = data.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream output = connection.getOutputStream()) { output.write(body); }
            int status = connection.getResponseCode();
            if (status != 200) {
                String detail = "Could not connect to the ExamLink session.";
                try { detail = read(connection.getErrorStream()).optString("error", detail); } catch (Exception ignored) { }
                throw new Rejected(status, detail);
            }
            return read(connection.getInputStream());
        } finally {
            connection.disconnect();
        }
    }

    private static JSONObject read(InputStream input) throws Exception {
        if (input == null) return new JSONObject();
        try (InputStream source = input; ByteArrayOutputStream result = new ByteArrayOutputStream()) {
            byte[] bytes = new byte[1024];
            int count;
            while ((count = source.read(bytes)) != -1) {
                if (result.size() + count > 8192) throw new IOException("ExamLink response is too large");
                result.write(bytes, 0, count);
            }
            return new JSONObject(new String(result.toByteArray(), StandardCharsets.UTF_8));
        }
    }
}
