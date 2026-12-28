// SPDX-License-Identifier: Apache-2.0
// The public calls of the Match API.

export const calls = Object.freeze([
  {
    "id": "oauth.metadata",
    "method": "GET",
    "path": "/.well-known/oauth-authorization-server",
    "group": "auth",
    "auth": "none",
    "scope": null,
    "device": false,
    "when": "now",
    "idempotency": false,
    "request": {},
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "issuer",
          "authorization_endpoint",
          "token_endpoint",
          "device_authorization_endpoint",
          "revocation_endpoint",
          "response_types_supported",
          "grant_types_supported",
          "code_challenge_methods_supported",
          "token_endpoint_auth_methods_supported",
          "scopes_supported",
          "authorization_response_iss_parameter_supported"
        ],
        "properties": {
          "issuer": {
            "type": "string",
            "format": "uri"
          },
          "authorization_endpoint": {
            "type": "string",
            "format": "uri"
          },
          "token_endpoint": {
            "type": "string",
            "format": "uri"
          },
          "device_authorization_endpoint": {
            "type": "string",
            "format": "uri"
          },
          "revocation_endpoint": {
            "type": "string",
            "format": "uri"
          },
          "response_types_supported": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "grant_types_supported": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "code_challenge_methods_supported": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "token_endpoint_auth_methods_supported": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "scopes_supported": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "authorization_response_iss_parameter_supported": {
            "type": "boolean"
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "RFC 8414 metadata"
  },
  {
    "id": "oauth.device.start",
    "method": "POST",
    "path": "/oauth/device",
    "group": "auth",
    "auth": "none",
    "scope": null,
    "device": false,
    "when": "now",
    "idempotency": false,
    "request": {
      "body": {
        "type": "object",
        "$comment": "open"
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "device_code",
          "user_code",
          "verification_uri",
          "verification_uri_complete",
          "expires_in",
          "interval"
        ],
        "properties": {
          "device_code": {
            "type": "string"
          },
          "user_code": {
            "type": "string",
            "pattern": "^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$"
          },
          "verification_uri": {
            "type": "string",
            "format": "uri"
          },
          "verification_uri_complete": {
            "type": "string",
            "format": "uri"
          },
          "expires_in": {
            "type": "integer"
          },
          "interval": {
            "type": "integer"
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "Starts a device flow; 10 per IP per 10 minutes"
  },
  {
    "id": "oauth.token",
    "method": "POST",
    "path": "/oauth/token",
    "group": "auth",
    "auth": "input",
    "scope": null,
    "device": false,
    "when": "now",
    "idempotency": false,
    "request": {
      "body": {
        "type": "object",
        "$comment": "open"
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "access_token",
          "token_type",
          "expires_in",
          "scope"
        ],
        "properties": {
          "access_token": {
            "type": "string"
          },
          "token_type": {
            "const": "Bearer"
          },
          "expires_in": {
            "type": "integer"
          },
          "scope": {
            "type": "string"
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "Issues a token"
  },
  {
    "id": "oauth.revoke",
    "method": "POST",
    "path": "/oauth/revoke",
    "group": "auth",
    "auth": "input",
    "scope": null,
    "device": false,
    "when": "now",
    "idempotency": false,
    "request": {
      "body": {
        "type": "object",
        "$comment": "open"
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [],
        "properties": {}
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "RFC 7009; possession of the token is enough"
  },
  {
    "id": "token.delete",
    "method": "DELETE",
    "path": "token",
    "group": "auth",
    "auth": "token",
    "scope": null,
    "device": true,
    "when": "now",
    "idempotency": false,
    "request": {},
    "responses": {
      "200": {
        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Ok"
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "Revokes the token used for this request"
  },
  {
    "id": "device.patch",
    "method": "PATCH",
    "path": "device",
    "group": "auth",
    "auth": "token",
    "scope": "board:device",
    "device": true,
    "when": "now",
    "idempotency": true,
    "request": {
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [],
        "properties": {
          "name": {
            "type": "string",
            "maxLength": 200
          }
        }
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "device"
        ],
        "properties": {
          "device": {
            "type": "object",
            "required": [
              "id",
              "name",
              "last_seen_at"
            ],
            "properties": {
              "id": {
                "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/TypeId"
              },
              "name": {
                "anyOf": [
                  {
                    "type": "string"
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "last_seen_at": {
                "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Time"
              }
            }
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "forbidden",
      "insufficient_scope"
    ],
    "reasons": [],
    "public": true,
    "summary": "`{ name? }`; keeps the calling installation's `devices` record current and answers it. The name a player sees for an approved link stays the one shown at approval"
  }
]);
