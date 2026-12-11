(function () {
  var publicConfig = {
    endpoint: "https://qijuw.app.workbuddy.host",
    oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
    publishableKey: "wbpk_NFOJ2IoBsUhSJKjmDcDAI6_btGk1evO5HNget7zV2rlFaw5hdaNNrFN"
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
