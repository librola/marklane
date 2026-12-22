package main

import (
	"net/http"
	"strconv"
	"strings"
)

// extractGatewayUser reads trusted user identity strictly from fnOS Unified Gateway headers:
// X-Trim-Userid, X-Trim-Isadmin, X-Trim-Username.
// Never trusts query params, request body, or cookies.
func extractGatewayUser(r *http.Request, devMode bool) (TrimUserContext, error) {
	rawUID := strings.TrimSpace(r.Header.Get("X-Trim-Userid"))
	rawAdmin := strings.TrimSpace(r.Header.Get("X-Trim-Isadmin"))
	rawName := strings.TrimSpace(r.Header.Get("X-Trim-Username"))

	if rawUID == "" {
		if devMode {
			return TrimUserContext{UID: 1000, Username: "dev-user", IsAdmin: true}, nil
		}
		return TrimUserContext{}, newAppError(http.StatusUnauthorized, "UNAUTHORIZED", "Missing trusted gateway header X-Trim-Userid", nil)
	}

	uid, err := strconv.ParseInt(rawUID, 10, 64)
	if err != nil || uid < 0 {
		return TrimUserContext{}, newAppError(http.StatusUnauthorized, "UNAUTHORIZED", "Invalid X-Trim-Userid header", nil)
	}

	isAdmin := rawAdmin == "1" || strings.EqualFold(rawAdmin, "true")
	username := rawName
	if username == "" || len(username) > 128 {
		username = "user-" + strconv.FormatInt(uid, 10)
	}

	return TrimUserContext{
		UID:      uid,
		Username: username,
		IsAdmin:  isAdmin,
	}, nil
}
