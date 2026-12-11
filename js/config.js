(function () {
  var publicConfig = {
    endpoint: "https://qijuchess.app.workbuddy.host",
    oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
    publishableKey: "wbpk_KDKk4uRjJ2aHHZx1E52Ci9_W2gLQv3avWCiSnTN0DW2XFarKNUVcU3A"
  };

  if (!window.WorkBuddyCloud || typeof window.WorkBuddyCloud.createWorkBuddyCloud !== "function") {
    window.CLOUD_READY = false;
    window.cloud = null;
    return;
  }

  window.cloud = window.WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: publicConfig.endpoint,
    oauthRelayBaseUrl: publicConfig.oauthRelayBaseUrl,
    publishableKey: publicConfig.publishableKey
  });
  window.CLOUD_READY = true;
})();
