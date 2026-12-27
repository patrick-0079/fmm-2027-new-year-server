//! These vectors also run against the TypeScript client and the standalone Node test driver.
use super::*;
use crate::room::{arcade, tables};
use serde_json::json;
use std::path::Path;

#[test]
fn public_protocol_metadata_matches_the_binary() {
    use sha2::{Digest, Sha256};
    let version: Value = serde_json::from_str(include_str!("../../protocol/version.json")).unwrap();
    let messages: Value =
        serde_json::from_str(include_str!("../../protocol/messages.json")).unwrap();
    assert_eq!(version["protocol"], PROTOCOL);
    assert_eq!(messages["transport"]["maxInput"], MAX_INPUT);
    assert_eq!(version["catalogSha256"], catalog_digest());
    assert_eq!(
        include_bytes!("../../catalog.json"),
        include_bytes!("../../protocol/catalog.json")
    );
    let digest = Sha256::digest(include_bytes!("../../protocol/fixtures/snow/rink.json"));
    assert_eq!(version["rinkSha256"], format!("{digest:x}"));
    assert_eq!(version["rinkSha256"], rink_digest());
    let rules = &messages["transport"]["compatibility"];
    assert_eq!(rules["rejected"], 412);
    assert_eq!(rules["headers"]["X-FMM-Protocol"], "protocol");
    assert_eq!(rules["headers"]["X-FMM-Catalog"], "catalogSha256");
    assert_eq!(rules["headers"]["X-FMM-Rink"], "rinkSha256");
}

fn bytes(fixture: &Value) -> Vec<u8> {
    let hex = fixture["hex"].as_str().unwrap();
    assert!(hex.len().is_multiple_of(2));
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn read_client_actions_and_reproduce_server_frames() {
    for group in ["login", "world", "mahjong", "property", "doudizhu", "snow"] {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("protocol/fixtures")
            .join(group)
            .join("frames.json");
        let cases: Vec<Value> = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let frame = bytes(&case);
            let body = payload(&frame).unwrap();
            let data = &case["value"];
            match case["kind"].as_str().unwrap() {
                "pack" => {
                    let Some(Request::Pack {
                        seq,
                        slots,
                        selected,
                    }) = parse(body)
                    else {
                        panic!("invalid pack fixture")
                    };
                    assert_eq!(
                        data,
                        &json!({"type":"pack","seq":seq,"slots":slots,"selected":selected})
                    );
                    assert!(crate::pack::Pack { slots, selected }.valid());
                }
                "held" => {
                    let Some(Request::Go { seq, command }) = parse(body) else {
                        panic!("invalid held fixture")
                    };
                    assert_eq!(seq, data["seq"].as_u64().unwrap() as u32);
                    assert_eq!(command, data["command"]);
                    assert!(matches!(serde_json::from_value(command),
                        Ok(crate::game::Command::Held {item:Some(id)}) if crate::catalog::GAME.hands.contains(&id)));
                }
                "api" => {
                    assert_eq!(&map::<Value>(body).unwrap(), data);
                    assert_eq!(seal(raw(data)).as_ref(), frame);
                }
                "move" => assert_eq!(&json!(Pose::read(body).unwrap()), data),
                "journey" => {
                    let Some(Request::Find { seq, category, id }) = parse(body) else {
                        panic!("invalid journey fixture")
                    };
                    assert_eq!(seq, data["seq"].as_u64().unwrap() as u32);
                    assert_eq!(category, "journey");
                    assert_eq!(data["id"], id);
                }
                "fable" => {
                    let Some(Request::Go { seq, command }) = parse(body) else {
                        panic!("invalid fable fixture")
                    };
                    assert_eq!(seq, data["seq"].as_u64().unwrap() as u32);
                    assert_eq!(command, data["command"]);
                    assert!(matches!(
                        serde_json::from_value(command),
                        Ok(crate::game::Command::Fable { .. })
                    ));
                }
                "pong" => {
                    let ts = u32::try_from(data["ts"].as_u64().unwrap()).unwrap();
                    assert_eq!(pong(ts, data["at"].as_i64().unwrap()).as_ref(), frame);
                }
                "list" => {
                    let Some(Request::Arcade {
                        cmd: arcade::Order::List { game, request },
                    }) = parse(body)
                    else {
                        panic!("invalid list fixture")
                    };
                    assert_eq!(json!(game), group);
                    assert_eq!(data["cmd"]["request"], request);
                }
                "action" => {
                    let (key, hand, step, op, n) = match (group, parse(body).unwrap()) {
                        (
                            "mahjong",
                            Request::Mahjong {
                                cmd:
                                    tables::Order::Act {
                                        key,
                                        hand,
                                        step,
                                        choice,
                                    },
                            },
                        )
                        | (
                            "property",
                            Request::Property {
                                cmd:
                                    tables::Order::Act {
                                        key,
                                        hand,
                                        step,
                                        choice,
                                    },
                            },
                        ) => (key, hand, step, "choice", choice),
                        (
                            "doudizhu",
                            Request::Doudizhu {
                                cmd:
                                    tables::Order::Bid {
                                        key,
                                        hand,
                                        step,
                                        value,
                                    },
                            },
                        ) => (key, hand, step, "value", usize::from(value)),
                        _ => panic!("unexpected action for {group}"),
                    };
                    let cmd = &data["cmd"];
                    assert_eq!(cmd["key"], key);
                    assert_eq!(cmd["hand"], hand);
                    assert_eq!(cmd["step"], step);
                    assert_eq!(cmd[op], n);
                }
                // The arena owns input decoding and checks this case in play::tests.
                "snowInput" => assert_eq!(body[0], 0x71),
                _ => panic!("unknown protocol fixture"),
            }
            let mut damaged = frame;
            damaged[1] ^= 1;
            assert!(payload(&damaged).is_none());
        }
    }
}
