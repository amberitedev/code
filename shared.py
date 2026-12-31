# Throwaway: the same test, with Minecraft on every address and the program on 127.0.0.1 with the same port.
import sys
p = "packages/copal/run/tests/servers.rs"
t = open(p, encoding="utf-8", newline="").read().replace("\r\n", "\n")
def r(a, b, n=1):
    global t
    assert t.count(a) == n, (a, t.count(a))
    t = t.replace(a, b)
r('"server-ip=127.0.0.1\\nserver-port', '"server-ip=\\nserver-port')
r('let start = test.launch(Duration::ZERO).sandbox("S-1-15-3-1");\n    let server = start.start().await.unwrap();\n    test.wait(&server, "take a connection", async |server| {\n        server.state().await.is_ok()\n    })\n    .await;\n    test.wait_until_ready(&server).await;\n    let public = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0));',
  'let start = test.launch_with([ARGS]).sandbox("S-1-15-3-1");\n    let server = start.start().await.unwrap();\n    test.wait(&server, "take a connection", async |server| {\n        server.state().await.is_ok()\n    })\n    .await;\n    test.wait_until_ready(&server).await;\n    let public = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, test.port));'
  .replace("ARGS", '"-Dsun.net.useExclusiveBind=%s"' % sys.argv[1]))
r("let public_udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))", "let public_udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, test.port))")
r("let minecraft = SocketAddrV4::new(Ipv4Addr::LOCALHOST, test.port);", "let minecraft = SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 2), test.port);")
open(p, "w", encoding="utf-8", newline="").write(t)
