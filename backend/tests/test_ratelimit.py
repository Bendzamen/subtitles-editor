from app.ratelimit import RateLimit, client_address


def scope(peer, **headers):
    return {"type": "http", "client": (peer, 1), "headers": [(k.encode(), v.encode()) for k, v in headers.items()]}


def test_window_slides():
    limiter = RateLimit(None)
    assert [limiter.wait_for(("a", "/"), 2, t) for t in (0, 30, 40)] == [0, 0, 20]
    assert limiter.wait_for(("a", "/"), 2, 60) == 0


def test_client_address():
    assert client_address(scope("10.0.0.1"), "X-Real-IP") == "10.0.0.1"
    assert client_address(scope("10.0.0.1", **{"x-real-ip": "203.0.113.7"}), "X-Real-IP") == "203.0.113.7"
    assert client_address(scope("10.0.0.1", **{"x-real-ip": "nonsense"}), "X-Real-IP") == "10.0.0.1"
    one, two = (client_address(scope(f"2001:db8:1:2::{n}"), "X-Real-IP") for n in (1, 2))
    assert one == two != client_address(scope("2001:db8:1:3::1"), "X-Real-IP")
    assert client_address(scope("::ffff:203.0.113.7"), "X-Real-IP") == "203.0.113.7"
