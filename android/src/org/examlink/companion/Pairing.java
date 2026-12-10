package org.examlink.companion;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;
import java.net.URI;
import java.security.SecureRandom;

final class Pairing {
    final String origin;
    final String ticket;

    private Pairing(String origin, String ticket) {
        this.origin = origin;
        this.ticket = ticket;
    }

    static Pairing parse(String link) {
        try {
            Uri uri = Uri.parse(link.trim());
            if (!"examlink".equals(uri.getScheme()) || !"pair".equals(uri.getAuthority()) || uri.getFragment() != null) return null;
            String ticket = uri.getQueryParameter("ticket");
            if (ticket == null || !ticket.matches("[A-Za-z0-9_-]{32}")) return null;
            URI base = URI.create(uri.getQueryParameter("origin"));
            if (base.getHost() == null || base.getRawUserInfo() != null || base.getRawQuery() != null || base.getRawFragment() != null ||
                    (base.getRawPath() != null && !base.getRawPath().isEmpty())) return null;
            if (!"https".equals(base.getScheme()) && !("http".equals(base.getScheme()) && privateAddress(base.getHost()))) return null;
            return new Pairing(base.toASCIIString(), ticket);
        } catch (RuntimeException exception) {
            return null;
        }
    }

    private static boolean privateAddress(String host) {
        if ("localhost".equals(host) || "[::1]".equals(host)) return true;
        String[] address = host.split("\\.");
        if (address.length != 4) return false;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!address[i].matches("0|[1-9][0-9]{0,2}")) return false;
            octets[i] = Integer.parseInt(address[i]);
            if (octets[i] > 255) return false;
        }
        return octets[0] == 127 || octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) ||
                (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31);
    }

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("exam-pairing", Context.MODE_PRIVATE);
    }

    String credential(Context context, String link) {
        SharedPreferences prefs = preferences(context);
        String previous = prefs.getString("credential", "");
        if (link.equals(prefs.getString("link", "")) && previous.matches("[A-Za-z0-9_-]{32}")) return previous;
        byte[] bytes = new byte[24];
        new SecureRandom().nextBytes(bytes);
        String token = Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        prefs.edit().putString("link", link).putString("credential", token).apply();
        return token;
    }
}
