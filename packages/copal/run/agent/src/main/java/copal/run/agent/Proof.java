package copal.run.agent;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Any program could have taken the port or opened the pipe, so both sides prove that they know the
 * token, without telling it. {@code prove} in {@code src/dial.rs} is the other end.
 */
public final class Proof {
    private static final int RANDOM_BYTES = 32;

    private Proof() {}

    /**
     * The address is the port or the name of the pipe. It is part of the proof, so that no program can
     * sit in between and pass it on. There is no time limit.
     */
    public static void prove(DataInputStream in, OutputStream out, byte[] address, byte[] token)
            throws IOException, GeneralSecurityException {
        byte[] ours = new byte[RANDOM_BYTES];
        new SecureRandom().nextBytes(ours);
        out.write(ours);
        out.flush();
        byte[] theirs = new byte[RANDOM_BYTES];
        in.readFully(theirs);
        byte[] proof = new byte[RANDOM_BYTES];
        in.readFully(proof);
        if (!MessageDigest.isEqual(proof, proof("program", address, token, ours, theirs))) {
            throw new IOException("This is not the program that asked");
        }
        out.write(proof("agent", address, token, ours, theirs));
        out.flush();
    }

    private static byte[] proof(String who, byte[] address, byte[] token, byte[] ours, byte[] theirs)
            throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(token, "HmacSHA256"));
        mac.update(("copal-run 1 " + who).getBytes(StandardCharsets.UTF_8));
        mac.update(address);
        mac.update(ours);
        return mac.doFinal(theirs);
    }
}
