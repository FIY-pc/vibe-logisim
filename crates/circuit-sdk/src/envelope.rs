//! Negotiate on the first ordinary request, before accepting any write.
//! Other stdio clients can still use the unversioned protocol.
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::LazyLock};
use vibe_circuit_services::contract::{Operation, VERSION, operations};

static OPS: LazyLock<BTreeMap<&str, Operation>> = LazyLock::new(operations);

pub(crate) fn check(req: &mut Value) -> Result<bool, Value> {
    let Some(version) = req.as_object_mut().and_then(|o| o.remove("sdkVersion")) else {
        return Ok(false);
    };
    let reject = |code: &str, message: &str| json!({"sdkVersion":VERSION,"error":{"code":code,"message":message}});
    if version != VERSION {
        return Err(reject(
            "PROTOCOL",
            "The circuit service and SDK versions do not match.",
        ));
    }
    let spec = req["op"].as_str().and_then(|op| OPS.get(op));
    if spec.is_none_or(|s| s.required.iter().any(|k| req.get(k).is_none())) {
        return Err(reject(
            "INVALID_REQUEST",
            "Unknown operation or missing arguments.",
        ));
    }
    Ok(true)
}

pub(crate) fn respond(versioned: bool, mut data: Value) -> Value {
    if versioned && data.is_object() {
        data["sdkVersion"] = json!(VERSION);
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_skew_and_missing_arguments_before_dispatch() {
        let mut change = json!({"op":"apply","sdkVersion":VERSION+1});
        assert_eq!(check(&mut change).unwrap_err()["error"]["code"], "PROTOCOL");
        let mut route =
            json!({"op":"route","sdkVersion":VERSION,"draft":"id","revision":"v","circuit":"main"});
        assert_eq!(
            check(&mut route).unwrap_err()["error"]["code"],
            "INVALID_REQUEST"
        );
        let mut ok = json!({"op":"new","sdkVersion":VERSION});
        assert_eq!(check(&mut ok), Ok(true));
        assert_eq!(ok, json!({"op":"new"}));
        assert_eq!(check(&mut ok), Ok(false));
    }
}
