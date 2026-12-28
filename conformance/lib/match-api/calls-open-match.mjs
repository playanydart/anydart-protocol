// SPDX-License-Identifier: Apache-2.0
// The public calls of the Match API.

export const calls = Object.freeze([
  {
    "id": "open_match.create",
    "method": "POST",
    "path": "open-match",
    "group": "open-match",
    "auth": "scope",
    "scope": "challenge:write",
    "device": true,
    "when": "later",
    "idempotency": true,
    "request": {
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "rules",
          "seats",
          "listing"
        ],
        "properties": {
          "rules": {
            "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/RulesInput"
          },
          "seats": {
            "type": "integer"
          },
          "listing": {
            "enum": [
              "public",
              "unlisted"
            ]
          },
          "rated": {
            "type": "boolean"
          },
          "board_types": {
            "enum": [
              "steel",
              "soft",
              "either"
            ]
          }
        }
      }
    },
    "responses": {
      "200": {
        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/OpenMatch"
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "invalid",
      "rules_invalid",
      "not_now",
      "rate_limited"
    ],
    "reasons": [
      "simulated_input",
      "match_live",
      "one_place"
    ],
    "public": true,
    "summary": "Creates an open-match listing (public or unlisted) holding p1 for the creator."
  },
  {
    "id": "open_matches.list",
    "method": "GET",
    "path": "open-matches",
    "group": "open-match",
    "auth": "member",
    "scope": null,
    "device": true,
    "when": "later",
    "idempotency": false,
    "request": {
      "query": {
        "type": "object",
        "additionalProperties": false,
        "required": [],
        "properties": {
          "game": {
            "enum": [
              "x01",
              "cricket",
              "gotcha",
              "all-fives",
              "bulls-and-20s",
              "cricket-tactics",
              "wild-card-cricket",
              "baseball",
              "bermuda-triangle",
              "golden-bull"
            ]
          },
          "board_format": {
            "enum": [
              "steel",
              "soft"
            ]
          },
          "seats": {
            "type": "string",
            "pattern": "^[2-8]$"
          }
        }
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "items"
        ],
        "properties": {
          "items": {
            "type": "array",
            "items": {
              "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/OpenMatch"
            }
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "invalid"
    ],
    "reasons": [],
    "public": true,
    "summary": "Lists open public listings the caller may join, newest first, at most 50."
  },
  {
    "id": "open_match.get",
    "method": "GET",
    "path": "open-match/{code}",
    "group": "open-match",
    "auth": "member",
    "scope": null,
    "device": true,
    "when": "later",
    "idempotency": false,
    "request": {
      "params": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "code"
        ],
        "properties": {
          "code": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          }
        }
      }
    },
    "responses": {
      "200": {
        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/OpenMatch"
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "not_found",
      "rate_limited"
    ],
    "reasons": [],
    "public": true,
    "summary": "Returns one open-match listing by its 6-character code."
  },
  {
    "id": "open_match.ready",
    "method": "POST",
    "path": "open-match/{code}/ready",
    "group": "open-match",
    "auth": "scope",
    "scope": "challenge:write",
    "device": true,
    "when": "later",
    "idempotency": false,
    "request": {
      "params": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "code"
        ],
        "properties": {
          "code": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          }
        }
      },
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "input",
          "board_format"
        ],
        "properties": {
          "input": {
            "enum": [
              "auto",
              "manual"
            ]
          },
          "board_format": {
            "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/BoardFormat"
          },
          "scorer": {
            "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/ScorerDescription"
          }
        }
      }
    },
    "responses": {},
    "produces": "ndjson",
    "stream": "open_match",
    "errors": [
      "not_found",
      "insufficient_scope",
      "invalid",
      "rules_invalid",
      "not_now",
      "rate_limited",
      "overloaded"
    ],
    "reasons": [
      "open_match_closed",
      "match_live",
      "one_place",
      "simulated_input",
      "filled"
    ],
    "public": true,
    "summary": "Claims a place and holds an NDJSON Ready stream until the open match fills or closes."
  },
  {
    "id": "open_match.cancel",
    "method": "POST",
    "path": "open-match/{code}/cancel",
    "group": "open-match",
    "auth": "scope",
    "scope": "challenge:write",
    "device": true,
    "when": "later",
    "idempotency": true,
    "request": {
      "params": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "code"
        ],
        "properties": {
          "code": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          }
        }
      },
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [],
        "properties": {}
      }
    },
    "responses": {
      "200": {
        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/OpenMatch"
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "not_found",
      "forbidden",
      "not_now",
      "rate_limited"
    ],
    "reasons": [
      "open_match_closed"
    ],
    "public": true,
    "summary": "Cancels an open-match listing (creator only); a repeated cancel answers 200 with the cancelled object."
  }
]);
