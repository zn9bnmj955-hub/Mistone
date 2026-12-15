import { describe, expect, it } from "vitest";
import { isAllowedPushEndpoint } from "./push-endpoint";

describe("isAllowedPushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/dGVzdA:APA91b",
    "https://fcm.googleapis.com/wp/dGVzdA",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAAA",
    "https://web.push.apple.com/QGx1Z3Vl",
    "https://api.push.apple.com/3/device/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
    "https://FCM.googleapis.com:443/fcm/send/x",
  ])("accepts %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "https://evil.example/x",
    "http://fcm.googleapis.com/fcm/send/x", // not https
    "https://fcm.googleapis.com:8443/fcm/send/x", // unusual port
    "https://user:pw@fcm.googleapis.com/fcm/send/x", // credentials
    "https://fcm.googleapis.com.evil.example/x",
    "https://evilfcm.googleapis.com/x", // other Google host
    "https://notify.windows.com.evil.example/x",
    "https://evilnotify.windows.com/x", // suffix without the dot
    "https://.notify.windows.com/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/x",
    "javascript:alert(1)",
    "not a url",
    "",
  ])("refuses %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });
});
