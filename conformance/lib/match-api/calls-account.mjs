// SPDX-License-Identifier: Apache-2.0
// The public calls of the Match API.

export const calls = Object.freeze([
  {
    "id": "account.get",
    "method": "GET",
    "path": "account",
    "group": "account",
    "auth": "scope",
    "scope": "profile:read",
    "device": true,
    "when": "now",
    "idempotency": false,
    "request": {},
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "id",
          "handle",
          "display_name",
          "avatar",
          "board_format_default",
          "ratings"
        ],
        "properties": {
          "id": {
            "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/UserId"
          },
          "handle": {
            "type": "string"
          },
          "display_name": {
            "type": "string"
          },
          "first_name": {
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "null"
              }
            ]
          },
          "last_name": {
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "null"
              }
            ]
          },
          "email": {
            "type": "string"
          },
          "avatar": {
            "anyOf": [
              {
                "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/AvatarCode"
              },
              {
                "type": "null"
              }
            ]
          },
          "adult": {
            "type": "boolean"
          },
          "board_format_default": {
            "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/BoardFormat"
          },
          "settings": {
            "type": "object",
            "required": [
              "challenge_from_anyone",
              "show_history_to_members",
              "leaderboard_opt_out",
              "show_stats_to_members",
              "show_online_to_friends",
              "chat_typed"
            ],
            "properties": {
              "challenge_from_anyone": {
                "type": "boolean"
              },
              "show_history_to_members": {
                "type": "boolean"
              },
              "leaderboard_opt_out": {
                "type": "boolean"
              },
              "show_stats_to_members": {
                "type": "boolean"
              },
              "show_online_to_friends": {
                "type": "boolean"
              },
              "chat_typed": {
                "type": "boolean"
              }
            }
          },
          "sign_in_methods": {
            "type": "array",
            "items": {
              "type": "object",
              "required": [
                "kind"
              ],
              "properties": {
                "kind": {
                  "enum": [
                    "email",
                    "passkey",
                    "google"
                  ]
                }
              }
            }
          },
          "ratings": {
            "type": "object"
          },
          "created_at": {
            "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Time"
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "Own account. With the session: everything, including first and last name, avatar and settings"
  },
  {
    "id": "account.follows.get",
    "method": "GET",
    "path": "account/follows",
    "group": "account",
    "auth": "scope",
    "scope": "challenge:write",
    "device": true,
    "when": "now",
    "idempotency": false,
    "request": {},
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "favourites",
          "recent_opponents"
        ],
        "properties": {
          "favourites": {
            "type": "array",
            "items": {
              "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/UserRef"
            }
          },
          "recent_opponents": {
            "type": "array",
            "items": {
              "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/UserRef"
            }
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [],
    "reasons": [],
    "public": true,
    "summary": "The pick-list: `{ favourites: [user reference], recent_opponents: [user reference] }`. `recent_opponents` = the 20 most recent distinct opponents from the user's matches that were not aborted, newest first; deleted users, blocked users (either direction) and users already in `favourites` are left out"
  },
  {
    "id": "user.get",
    "method": "GET",
    "path": "user/{handle}",
    "group": "account",
    "auth": "member",
    "scope": null,
    "device": true,
    "when": "now",
    "idempotency": false,
    "request": {
      "params": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "handle"
        ],
        "properties": {
          "handle": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          }
        }
      }
    },
    "responses": {
      "200": {
        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Profile"
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "not_found"
    ],
    "reasons": [],
    "public": true,
    "summary": "A member's profile: id, handle, display name, avatar, default board format, games played, ratings, edits, ability, band and tournament record; nothing else. An unknown or released handle, a deleted account and an account that blocked the caller are `404`"
  },
  {
    "id": "user.stats",
    "method": "GET",
    "path": "user/{handle}/stats",
    "group": "account",
    "auth": "member",
    "scope": null,
    "device": true,
    "when": "now",
    "idempotency": false,
    "request": {
      "params": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "handle"
        ],
        "properties": {
          "handle": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          }
        }
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "scope",
          "matches",
          "groups",
          "totals"
        ],
        "properties": {
          "scope": {
            "enum": [
              "all",
              "shared"
            ]
          },
          "matches": {
            "type": "object",
            "required": [
              "played",
              "won",
              "lost"
            ],
            "properties": {
              "played": {
                "type": "integer"
              },
              "won": {
                "type": "integer"
              },
              "lost": {
                "type": "integer"
              }
            }
          },
          "groups": {
            "type": "array",
            "items": {
              "type": "object",
              "required": [
                "game_id",
                "group_key",
                "group_label",
                "legs",
                "lines",
                "bests"
              ],
              "properties": {
                "game_id": {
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
                "group_key": {
                  "type": "string"
                },
                "group_label": {
                  "type": "string"
                },
                "legs": {
                  "type": "object",
                  "required": [
                    "played",
                    "won",
                    "lost",
                    "unfinished",
                    "totals"
                  ],
                  "properties": {
                    "played": {
                      "type": "integer"
                    },
                    "won": {
                      "type": "integer"
                    },
                    "lost": {
                      "type": "integer"
                    },
                    "unfinished": {
                      "type": "integer"
                    },
                    "totals": {
                      "type": "integer"
                    }
                  }
                },
                "lines": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "required": [
                      "label",
                      "value"
                    ],
                    "properties": {
                      "label": {
                        "type": "string"
                      },
                      "value": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "number"
                          }
                        ]
                      }
                    }
                  }
                },
                "bests": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "required": [
                      "record_id",
                      "label",
                      "display",
                      "value",
                      "match_id",
                      "leg_no",
                      "set_at"
                    ],
                    "properties": {
                      "record_id": {
                        "type": "string"
                      },
                      "label": {
                        "type": "string"
                      },
                      "display": {
                        "type": "string"
                      },
                      "value": {
                        "type": "number"
                      },
                      "match_id": {
                        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/TypeId"
                      },
                      "leg_no": {
                        "type": "integer"
                      },
                      "set_at": {
                        "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Time"
                      }
                    }
                  }
                }
              }
            }
          },
          "totals": {
            "type": "array",
            "items": {
              "type": "object",
              "required": [
                "game_id",
                "record_id",
                "label",
                "display",
                "value",
                "set_at"
              ],
              "properties": {
                "game_id": {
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
                "record_id": {
                  "type": "string"
                },
                "label": {
                  "type": "string"
                },
                "display": {
                  "type": "string"
                },
                "value": {
                  "type": "number"
                },
                "set_at": {
                  "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Time"
                }
              }
            }
          },
          "local": {
            "type": "array",
            "items": {
              "type": "object",
              "required": [
                "game_id",
                "group_key",
                "group_label",
                "stats_source",
                "games",
                "lines"
              ],
              "properties": {
                "game_id": {
                  "type": "string"
                },
                "group_key": {
                  "type": "string"
                },
                "group_label": {
                  "type": "string"
                },
                "stats_source": {
                  "enum": [
                    "hub",
                    "client"
                  ]
                },
                "games": {
                  "type": "object",
                  "required": [
                    "played",
                    "won"
                  ],
                  "properties": {
                    "played": {
                      "type": "integer"
                    },
                    "won": {
                      "type": "integer"
                    }
                  }
                },
                "lines": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "required": [
                      "label",
                      "value"
                    ],
                    "properties": {
                      "label": {
                        "type": "string"
                      },
                      "value": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "number"
                          }
                        ]
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "not_found",
      "forbidden"
    ],
    "reasons": [],
    "public": true,
    "summary": "Stats with scope `all` (own, or the member shows stats to members) or `shared` (only the matches against the caller); `403` when neither holds"
  },
  {
    "id": "user.matches",
    "method": "GET",
    "path": "user/{handle}/matches",
    "group": "account",
    "auth": "member",
    "scope": null,
    "device": true,
    "when": "now",
    "idempotency": false,
    "request": {
      "params": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "handle"
        ],
        "properties": {
          "handle": {
            "type": "string",
            "minLength": 1,
            "maxLength": 64
          }
        }
      },
      "query": {
        "type": "object",
        "additionalProperties": false,
        "required": [],
        "properties": {
          "limit": {
            "type": "string",
            "pattern": "^([1-9][0-9]?|100)$"
          },
          "before": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200
          }
        }
      }
    },
    "responses": {
      "200": {
        "type": "object",
        "required": [
          "items",
          "next"
        ],
        "properties": {
          "items": {
            "type": "array",
            "items": {
              "anyOf": [
                {
                  "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/MatchSummary"
                },
                {
                  "type": "object",
                  "required": [
                    "id",
                    "kind",
                    "game_id",
                    "group_key",
                    "group_label",
                    "played_at",
                    "won",
                    "finished",
                    "stats",
                    "stats_source",
                    "uploaded_at"
                  ],
                  "properties": {
                    "id": {
                      "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/TypeId"
                    },
                    "kind": {
                      "const": "local"
                    },
                    "game_id": {
                      "type": "string"
                    },
                    "group_key": {
                      "type": "string"
                    },
                    "group_label": {
                      "type": "string"
                    },
                    "played_at": {
                      "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Time"
                    },
                    "won": {
                      "type": "boolean"
                    },
                    "finished": {
                      "type": "boolean"
                    },
                    "stats": {
                      "type": "object"
                    },
                    "stats_source": {
                      "enum": [
                        "hub",
                        "client"
                      ]
                    },
                    "uploaded_at": {
                      "$ref": "https://anydart.com/protocol/schema/anydart-match-v0.schema.json#/$defs/Time"
                    }
                  }
                }
              ]
            }
          },
          "next": {
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "null"
              }
            ]
          }
        }
      }
    },
    "produces": "json",
    "stream": null,
    "errors": [
      "not_found"
    ],
    "reasons": [],
    "public": true,
    "summary": "Finished matches newest first, as the caller may see them: `members` matches and the matches the caller played in; the caller's own list also holds their uploaded local games (`kind: \"local\"`)"
  }
]);
