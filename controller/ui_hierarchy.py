"""Decode complete UI evidence without device I/O or fallback policy."""
from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from controller_contracts import ControllerError, PACKAGE


def parse_ui(xml: str) -> list[dict]:
    if "<!DOCTYPE" in xml.upper() or "<!ENTITY" in xml.upper():
        raise ControllerError("INVALID_UI", "DTD/entity UI documents are not supported")
    if len(xml) > 8 * 1024 * 1024:
        raise ControllerError("INVALID_UI", "UI document exceeds size limit")
    start = xml.find("<?xml")
    if start < 0:
        start = xml.find("<hierarchy")
    if start < 0:
        raise ControllerError("INVALID_UI", "No UI hierarchy returned")
    try:
        root = ET.fromstring(xml[start:])
    except ET.ParseError:
        raise ControllerError("INVALID_UI", "Malformed UI hierarchy") from None
    elements = list(root.iter('node'))
    if len(elements) > 10000:
        raise ControllerError('INVALID_UI', 'UI node limit exceeded')
    if any(n.attrib.get('password') == 'true' for n in elements) and any(n.attrib.get('password') not in {'true', 'false'} for n in elements):
        return [{'password': True, 'text': '', 'description': ''}]
    parents = {id(child): id(parent) for parent in elements for child in parent if child.tag == 'node'}
    result, identities = [], {}
    for index, node in enumerate(elements):
        attr = node.attrib
        if attr.get("password") not in {"true", "false"}:
            raise ControllerError("PASSWORD_STATE_UNKNOWN", "Every UI node must explicitly identify password state; observation denied")
        password = attr["password"] == "true"
        bounds = re.fullmatch(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", attr.get("bounds", ""))
        if not bounds:
            if password:
                # Even an unpositioned password control denies the whole frame.
                result.append({"password": True, "text": "", "description": ""})
            continue
        item = {"id": f"ui-{len(result)}", "text": "" if password else attr.get("text", ""), "description": "" if password else attr.get("content-desc", ""), "resourceId": attr.get("resource-id", ""), "className": attr.get("class", ""), "package": attr.get("package", ""), "bounds": [int(x) for x in bounds.groups()], "clickable": attr.get("clickable") == "true", "editable": attr.get("editable") == "true" or attr.get("class", "").endswith("EditText"), "password": password, "focused": attr.get("focused") == "true",
                'enabled': attr.get('enabled', 'true') == 'true', 'visible': attr.get('visible-to-user', 'true') == 'true',
                'focusable': attr.get('focusable') == 'true', 'scrollable': attr.get('scrollable') == 'true', 'selected': attr.get('selected') == 'true'}
        if parents.get(id(node)) in identities:
            item['parentId'] = identities[parents[id(node)]]
        identities[id(node)] = item['id']
        result.append(item)
    if not result:
        raise ControllerError("UI_EVIDENCE_UNAVAILABLE", "UI hierarchy contains no positioned security evidence; observation denied")
    return result


def parse_portal_full(raw: str, expected_package: str, allow_password: bool = False) -> list[dict] | None:
    """Only unfiltered full-state evidence is eligible. None means unavailable.

    Parsed security ambiguity is an error, never permission to capture a PNG or
    fall back to a filtered tree. Never include device text in exceptions.
    """
    if len(raw.encode("utf-8")) > 8 * 1024 * 1024:
        raise ControllerError("PORTAL_STATE_LIMIT", "Portal full state exceeds size limit; observation denied")
    match = re.fullmatch(r"\s*(?:Row:\s*0\s+result=)?(\{.*\})\s*", raw, re.S)
    if not match:
        return None

    def object_pairs(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ControllerError("PORTAL_INVALID_STATE", "Duplicate full-state JSON keys; observation denied")
            value[key] = item
        return value

    def decode(value):
        try:
            return json.loads(value, object_pairs_hook=object_pairs)
        except json.JSONDecodeError:
            return None
        except (RecursionError, ValueError):
            raise ControllerError("PORTAL_STATE_LIMIT", "Portal full-state JSON exceeds parsing limits") from None

    envelope = decode(match.group(1))
    if not isinstance(envelope, dict) or envelope.get("status") != "success":
        return None
    serialized = envelope.get("result")
    # Portal versions return full state either as an object or a JSON string.
    # Both pass the same explicit foreground/password/tree validation below.
    if not isinstance(serialized, (str, dict)):
        return None
    state = decode(serialized) if isinstance(serialized, str) else serialized
    if not isinstance(state, dict) or not isinstance(state.get("a11y_tree"), (dict, list)):
        return None
    # Full-state Android roots may be a single nested node, unlike filtered
    # endpoints which return a list. Validate every node after normalizing.
    tree = [state["a11y_tree"]] if isinstance(state["a11y_tree"], dict) else state["a11y_tree"]
    if not tree:
        # A success envelope with no nodes provides no password evidence. Obtain
        # a fresh legacy hierarchy instead of treating emptiness as safe.
        return None
    stack = [(entry, 1) for entry in reversed(tree)]
    nodes, parents = [], {}
    security_unknown = password_found = False
    while stack:
        item, depth = stack.pop()
        if depth > 64 or len(nodes) >= 10000:
            raise ControllerError("PORTAL_STATE_LIMIT", "Portal full-state tree exceeds depth/node limits")
        if not isinstance(item, dict):
            raise ControllerError("PORTAL_INVALID_STATE", "Portal full-state tree contains invalid nodes")
        nodes.append(item)
        password_found = password_found or item.get("isPassword") is True
        security_unknown = security_unknown or type(item.get("isPassword")) is not bool
        children = item.get("children", [])
        if not isinstance(children, list):
            raise ControllerError("PORTAL_INVALID_STATE", "Portal full-state children are invalid")
        if len(stack) + len(children) + len(nodes) > 10000:
            raise ControllerError("PORTAL_STATE_LIMIT", "Portal full-state tree exceeds node limit")
        parents.update({id(child): id(item) for child in children})
        stack.extend((child, depth + 1) for child in reversed(children))
    # Known positive evidence is never discarded in favor of another source.
    if password_found and not allow_password:
        return [{"password": True}]
    if security_unknown:
        raise ControllerError("PASSWORD_STATE_UNKNOWN", "Every full-state node must explicitly identify password state; observation denied")
    result, identities = [], {}
    geometry_unavailable = False
    for item in nodes:
        bounds = item.get("boundsInScreen")
        if not isinstance(bounds, dict) or any(type(bounds.get(k)) is not int or abs(bounds[k]) > 100000 for k in ("left", "top", "right", "bottom")):
            raise ControllerError("PORTAL_INVALID_STATE", "Portal full-state bounds are invalid")
        rect = [bounds[k] for k in ("left", "top", "right", "bottom")]
        inverted = rect[2] < rect[0] or rect[3] < rect[1]
        for key in ("resourceId", "className", "packageName", "text", "contentDescription"):
            if key in item and item[key] is not None and (not isinstance(item[key], str) or len(item[key]) > 128 * 1024):
                raise ControllerError("PORTAL_INVALID_STATE", "Portal full-state text fields are invalid")
        for key in ('isClickable', 'isEditable', 'isFocused', 'isEnabled', 'isVisibleToUser', 'isFocusable', 'isScrollable', 'isSelected'):
            if key in item and type(item[key]) is not bool:
                raise ControllerError("PORTAL_INVALID_STATE", "Portal full-state control flags are invalid")
        if inverted:
            # Clipped passive TextViews can have bottom < top on real Android.
            # All password evidence and this node's fields were checked above.
            # Omit only unpositionable labels; never hide an interactive target.
            passive_label = item.get("className") == "android.widget.TextView" and not any(item.get(k, False) for k in ("isClickable", "isEditable", "isFocused"))
            if not passive_label:
                geometry_unavailable = True
            continue
        mapped = {"id": f"ui-{len(result)}", "text": item.get("text") or "", "description": item.get("contentDescription") or "",
                  "resourceId": item.get("resourceId") or "", "className": item.get("className") or "", "package": item.get("packageName") or "",
                  "bounds": rect, "clickable": item.get("isClickable", False), "editable": item.get("isEditable", False),
                  "password": item.get("isPassword", False), "focused": item.get("isFocused", False), 'enabled': item.get('isEnabled', True), 'visible': item.get('isVisibleToUser', True),
                  'focusable': item.get('isFocusable', False), 'scrollable': item.get('isScrollable', False), 'selected': item.get('isSelected', False)}
        if parents.get(id(item)) in identities:
            mapped['parentId'] = identities[parents[id(item)]]
        identities[id(item)] = mapped['id']
        result.append(mapped)
    if geometry_unavailable or not result:
        return None  # Interactive geometry still requires an independent fresh XML source.
    # The Portal metadata and tree can each lag independently of ADB. Never
    # let stale metadata hide positive/unknown password evidence checked above.
    phone = state.get("phone_state")
    if not isinstance(phone, dict) or not isinstance(phone.get("packageName"), str) or not (PACKAGE.fullmatch(phone["packageName"]) or phone["packageName"] == "android"):
        return None  # Unbound tree; only a separate fresh source may establish the current UI.
    if phone["packageName"] != expected_package:
        return None  # Unusable snapshot; fresh XML must independently prove UI.
    # Portal phone_state can advance before its accessibility tree does. Only
    # after all password/schema checks, require evidence from the actual app;
    # system/IME decoration may coexist, but cannot alone establish freshness.
    if not any(node["package"] == expected_package for node in result):
        return None
    return result

