"use strict";

const { isAllowedUrl } = require("./origin");

/**
 * Decides a permission request or check. Only pages on the configured origin get anything:
 * clipboard writes, and the camera (`media` asking for video only, never audio) for the
 * site's camera scanner. Everything else is denied, including on the local offline and
 * settings pages.
 */
function isPermissionAllowed({ permission, requestingUrl, configuredUrl, mediaTypes }) {
  if (!isAllowedUrl(requestingUrl, configuredUrl)) return false;
  if (permission === "clipboard-sanitized-write") return true;
  if (permission === "media") {
    return (
      Array.isArray(mediaTypes) && mediaTypes.length > 0 && mediaTypes.every((type) => type === "video")
    );
  }
  return false;
}

module.exports = { isPermissionAllowed };
