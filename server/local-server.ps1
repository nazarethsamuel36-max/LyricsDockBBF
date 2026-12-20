<#
.SYNOPSIS
  Worship Runtime — Zero-Node.js Offline Local Server (HTTP + WebSocket)

  Runs natively on Windows 10/11 using built-in PowerShell + .NET Framework.
  No Node.js, no Python, no .exe, and NO Administrator privileges required!

  Serves dist/ (including all 733 songs in dist/exports/), provides in-memory
  rooms and real-time WebSocket relay over mixer Wi-Fi (LAN IPv4).
#>

param(
  [int]$Port = 8080,
  [switch]$NoOpen
)

$ErrorActionPreference = "Stop"
$ScriptDir = $PSScriptRoot

$DistDir = $null
foreach ($candidate in @(
  (Join-Path $ScriptDir "dist"),
  (Join-Path (Split-Path $ScriptDir -Parent) "dist")
)) {
  if (Test-Path (Join-Path $candidate "index.html") -PathType Leaf) {
    $DistDir = [System.IO.Path]::GetFullPath($candidate)
    break
  }
}

if (-not $DistDir) {
  Write-Host "[ERROR] Could not find dist\index.html. Keep Start.bat beside the dist folder." -ForegroundColor Red
  exit 1
}

# C# 5 compatible multi-threaded TcpListener HTTP + RFC 6455 WebSocket server
$source = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace WorshipRuntimeLocal
{
    public sealed class LanCandidate
    {
        public string InterfaceName;
        public string Ip;
        public int Score;
    }

    public sealed class WsClient
    {
        public TcpClient Tcp;
        public NetworkStream Stream;
        public object WriteLock = new object();
        public string RoomId;
        public string DeviceId;
    }

    public sealed class LocalServer
    {
        private const string WsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
        private const int MaxWsPayload = 1024 * 1024;
        private const int MaxHttpBody = 1024 * 1024;

        private static readonly Regex VirtualIfaceRe = new Regex(
            @"(virtual|vbox|vmware|hyper-v|vethernet|wsl|docker|loopback|bluetooth|tailscale|zerotier|hamachi|\btun\b|\btap\b)",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly Regex WifiIfaceRe = new Regex(
            @"(wi-?fi|wireless|wlan|airport)",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly Dictionary<string, string> MimeTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { ".html", "text/html; charset=utf-8" },
            { ".js", "application/javascript; charset=utf-8" },
            { ".mjs", "application/javascript; charset=utf-8" },
            { ".css", "text/css; charset=utf-8" },
            { ".json", "application/json; charset=utf-8" },
            { ".webmanifest", "application/manifest+json; charset=utf-8" },
            { ".svg", "image/svg+xml" },
            { ".png", "image/png" },
            { ".jpg", "image/jpeg" },
            { ".jpeg", "image/jpeg" },
            { ".webp", "image/webp" },
            { ".gif", "image/gif" },
            { ".ico", "image/x-icon" },
            { ".woff", "font/woff" },
            { ".woff2", "font/woff2" },
            { ".ttf", "font/ttf" },
            { ".map", "application/json; charset=utf-8" },
            { ".txt", "text/plain; charset=utf-8" }
        };

        private readonly string _distDir;
        private readonly object _stateLock = new object();
        private readonly Dictionary<string, Dictionary<string, object>> _roomsById = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, string> _roomIdByPassword = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, Dictionary<string, Dictionary<string, object>>> _participantsByRoom = new Dictionary<string, Dictionary<string, Dictionary<string, object>>>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, Dictionary<string, object>> _stateByRoom = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, HashSet<WsClient>> _socketsByRoom = new Dictionary<string, HashSet<WsClient>>(StringComparer.OrdinalIgnoreCase);

        private TcpListener _listener;
        private volatile bool _running;
        private int _activePort;
        private Dictionary<string, object> _defaultRoom;

        public int ActivePort { get { return _activePort; } }
        public string DefaultRoomCode { get { return _defaultRoom != null ? (string)_defaultRoom["password"] : ""; } }

        public LocalServer(string distDir)
        {
            _distDir = Path.GetFullPath(distDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            _defaultRoom = CreateRoomInternal(GenerateRoomCode(4), "local-server");
        }

        private static JavaScriptSerializer NewJson()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = 8 * 1024 * 1024;
            return s;
        }

        private static string GenerateRoomCode(int length)
        {
            const string chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
            byte[] buf = new byte[length];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buf);
            }
            char[] outChars = new char[length];
            for (int i = 0; i < length; i++)
            {
                outChars[i] = chars[buf[i] % chars.Length];
            }
            return new string(outChars);
        }

        private static bool IsPrivateIpv4(string ip)
        {
            if (ip.StartsWith("192.168.")) return true;
            if (ip.StartsWith("10.")) return true;
            if (ip.StartsWith("172."))
            {
                string[] parts = ip.Split('.');
                int second;
                if (parts.Length >= 2 && int.TryParse(parts[1], out second))
                {
                    return second >= 16 && second <= 31;
                }
            }
            return false;
        }

        public static List<LanCandidate> GetLanIps()
        {
            List<LanCandidate> list = new List<LanCandidate>();
            try
            {
                NetworkInterface[] ifaces = NetworkInterface.GetAllNetworkInterfaces();
                foreach (NetworkInterface ni in ifaces)
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                        ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    string label = (ni.Name ?? "") + " " + (ni.Description ?? "");
                    if (VirtualIfaceRe.IsMatch(label)) continue;

                    IPInterfaceProperties props = ni.GetIPProperties();
                    foreach (UnicastIPAddressInformation uni in props.UnicastAddresses)
                    {
                        if (uni.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string ip = uni.Address.ToString();
                        if (ip.StartsWith("127.") || ip.StartsWith("169.254.")) continue;
                        if (!IsPrivateIpv4(ip)) continue;

                        int score = 0;
                        if (ni.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 || WifiIfaceRe.IsMatch(label)) score += 10;
                        if (ip.StartsWith("192.168.")) score += 5;
                        else if (ip.StartsWith("10.")) score += 3;
                        if (ip == "192.168.137.1") score += 8;

                        LanCandidate c = new LanCandidate();
                        c.InterfaceName = ni.Name;
                        c.Ip = ip;
                        c.Score = score;
                        list.Add(c);
                    }
                }
            }
            catch
            {
                // Return empty list if network enumeration fails
            }

            list.Sort(delegate(LanCandidate a, LanCandidate b) { return b.Score.CompareTo(a.Score); });
            return list;
        }

        public void Start(int startPort, int maxAttempts)
        {
            int port = startPort;
            for (int i = 0; i <= maxAttempts; i++)
            {
                try
                {
                    TcpListener listener = new TcpListener(IPAddress.Any, port);
                    listener.Start(64);
                    _listener = listener;
                    _activePort = port;
                    _running = true;
                    break;
                }
                catch (SocketException)
                {
                    if (i == maxAttempts) throw;
                    Console.WriteLine("Port " + port + " is in use, trying " + (port + 1) + "...");
                    port++;
                }
            }

            Thread acceptThread = new Thread(AcceptLoop);
            acceptThread.IsBackground = true;
            acceptThread.Start();
        }

        public void Stop()
        {
            _running = false;
            try
            {
                if (_listener != null) _listener.Stop();
            }
            catch { }
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                TcpClient client = null;
                try
                {
                    client = _listener.AcceptTcpClient();
                    client.NoDelay = true;
                    ThreadPool.QueueUserWorkItem(HandleConnection, client);
                }
                catch
                {
                    if (client != null)
                    {
                        try { client.Close(); } catch { }
                    }
                    if (!_running) break;
                }
            }
        }

        private void HandleConnection(object state)
        {
            TcpClient tcp = (TcpClient)state;
            NetworkStream stream = null;
            try
            {
                tcp.ReceiveTimeout = 30000;
                tcp.SendTimeout = 15000;
                stream = tcp.GetStream();

                // Read HTTP headers byte-by-byte / buffered up to \r\n\r\n
                List<byte> headerBytes = new List<byte>();
                byte[] chunk = new byte[4096];
                int headerEnd = -1;
                byte[] leftover = new byte[0];

                while (headerEnd == -1)
                {
                    int read = stream.Read(chunk, 0, chunk.Length);
                    if (read <= 0) return;
                    for (int i = 0; i < read; i++) headerBytes.Add(chunk[i]);
                    if (headerBytes.Count > 65536) return;

                    byte[] arr = headerBytes.ToArray();
                    headerEnd = FindHeaderEnd(arr);
                    if (headerEnd != -1)
                    {
                        int bodyStart = headerEnd + 4;
                        int leftoverLen = arr.Length - bodyStart;
                        if (leftoverLen > 0)
                        {
                            leftover = new byte[leftoverLen];
                            Array.Copy(arr, bodyStart, leftover, 0, leftoverLen);
                        }
                        headerBytes = new List<byte>(headerEnd);
                        for (int i = 0; i < headerEnd; i++) headerBytes.Add(arr[i]);
                    }
                }

                string headerText = Encoding.ASCII.GetString(headerBytes.ToArray());
                string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                if (lines.Length == 0) return;

                string[] reqParts = lines[0].Split(' ');
                if (reqParts.Length < 2) return;
                string method = reqParts[0].ToUpperInvariant();
                string rawTarget = reqParts[1];

                Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    int colon = lines[i].IndexOf(':');
                    if (colon <= 0) continue;
                    string k = lines[i].Substring(0, colon).Trim();
                    string v = lines[i].Substring(colon + 1).Trim();
                    headers[k] = v;
                }

                string pathOnly = rawTarget;
                int qIdx = pathOnly.IndexOf('?');
                if (qIdx >= 0) pathOnly = pathOnly.Substring(0, qIdx);
                string pathname = Uri.UnescapeDataString(pathOnly);

                // WebSocket upgrade check
                string upgradeVal;
                if (headers.TryGetValue("Upgrade", out upgradeVal) &&
                    upgradeVal.Equals("websocket", StringComparison.OrdinalIgnoreCase) &&
                    pathname == "/ws")
                {
                    HandleWebSocket(tcp, stream, headers, leftover);
                    return;
                }

                // Read HTTP request body if Content-Length present
                byte[] bodyBytes = new byte[0];
                string clVal;
                if (headers.TryGetValue("Content-Length", out clVal))
                {
                    int contentLen;
                    if (int.TryParse(clVal, out contentLen) && contentLen > 0)
                    {
                        if (contentLen > MaxHttpBody)
                        {
                            SendJson(stream, 413, "Payload Too Large", new Dictionary<string, object> { { "error", "Body too large" } });
                            return;
                        }
                        bodyBytes = ReadExactBody(stream, leftover, contentLen);
                    }
                }

                HandleHttpRequest(stream, method, pathname, bodyBytes);
            }
            catch
            {
                // Ignore client disconnects / malformed requests
            }
            finally
            {
                try { if (stream != null) stream.Close(); } catch { }
                try { tcp.Close(); } catch { }
            }
        }

        private static int FindHeaderEnd(byte[] arr)
        {
            for (int i = 0; i <= arr.Length - 4; i++)
            {
                if (arr[i] == 13 && arr[i + 1] == 10 && arr[i + 2] == 13 && arr[i + 3] == 10)
                {
                    return i;
                }
            }
            return -1;
        }

        private static byte[] ReadExactBody(NetworkStream stream, byte[] leftover, int contentLen)
        {
            byte[] body = new byte[contentLen];
            int copied = Math.Min(leftover.Length, contentLen);
            if (copied > 0) Array.Copy(leftover, 0, body, 0, copied);
            int offset = copied;
            while (offset < contentLen)
            {
                int r = stream.Read(body, offset, contentLen - offset);
                if (r <= 0) break;
                offset += r;
            }
            return body;
        }

        private Dictionary<string, object> CreateRoomInternal(string passwordRaw, string ownerId)
        {
            lock (_stateLock)
            {
                string password = string.IsNullOrEmpty(passwordRaw) ? GenerateRoomCode(4) : passwordRaw.Trim().ToUpperInvariant();
                string existingId;
                if (_roomIdByPassword.TryGetValue(password, out existingId))
                {
                    Dictionary<string, object> existing;
                    if (_roomsById.TryGetValue(existingId, out existing) && Convert.ToBoolean(existing["is_active"]))
                    {
                        return null;
                    }
                }

                string now = DateTime.UtcNow.ToString("o");
                string id = Guid.NewGuid().ToString();
                Dictionary<string, object> room = new Dictionary<string, object>
                {
                    { "id", id },
                    { "password", password },
                    { "owner_id", string.IsNullOrEmpty(ownerId) ? "local-server" : ownerId },
                    { "created_at", now },
                    { "expires_at", null },
                    { "is_active", true }
                };

                _roomsById[id] = room;
                _roomIdByPassword[password] = id;
                _participantsByRoom[id] = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
                _stateByRoom[id] = new Dictionary<string, object>
                {
                    { "id", Guid.NewGuid().ToString() },
                    { "room_id", id },
                    { "current_song_id", null },
                    { "current_section_index", 0 },
                    { "current_slide_index", 0 },
                    { "live_song_id", null },
                    { "live_section_index", 0 },
                    { "live_slide_index", 0 },
                    { "is_live_active", false },
                    { "presentation_density", 1 },
                    { "updated_at", now }
                };

                return room;
            }
        }

        private Dictionary<string, object> UpsertParticipant(string roomId, string deviceId, string deviceType)
        {
            lock (_stateLock)
            {
                Dictionary<string, Dictionary<string, object>> map;
                if (!_participantsByRoom.TryGetValue(roomId, out map))
                {
                    map = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
                    _participantsByRoom[roomId] = map;
                }
                string now = DateTime.UtcNow.ToString("o");
                Dictionary<string, object> existing;
                Dictionary<string, object> participant;
                if (map.TryGetValue(deviceId, out existing))
                {
                    participant = new Dictionary<string, object>(existing);
                    participant["device_type"] = string.IsNullOrEmpty(deviceType) ? existing["device_type"] : deviceType;
                    participant["last_active"] = now;
                }
                else
                {
                    participant = new Dictionary<string, object>
                    {
                        { "id", Guid.NewGuid().ToString() },
                        { "room_id", roomId },
                        { "device_id", deviceId },
                        { "device_type", string.IsNullOrEmpty(deviceType) ? "viewer" : deviceType },
                        { "joined_at", now },
                        { "last_active", now }
                    };
                }
                map[deviceId] = participant;
                return participant;
            }
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            if (dict == null) return "";
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return "";
            return Convert.ToString(val);
        }

        private static Dictionary<string, object> ParseJsonObject(byte[] bodyBytes)
        {
            if (bodyBytes == null || bodyBytes.Length == 0) return new Dictionary<string, object>();
            string text = Encoding.UTF8.GetString(bodyBytes);
            if (string.IsNullOrEmpty(text.Trim())) return new Dictionary<string, object>();
            object obj = NewJson().DeserializeObject(text);
            Dictionary<string, object> dict = obj as Dictionary<string, object>;
            return dict ?? new Dictionary<string, object>();
        }

        private void HandleHttpRequest(NetworkStream stream, string method, string pathname, byte[] bodyBytes)
        {
            if (method == "OPTIONS" && pathname.StartsWith("/api/"))
            {
                string resp = "HTTP/1.1 204 No Content\r\n" +
                    "Access-Control-Allow-Origin: *\r\n" +
                    "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                    "Access-Control-Allow-Headers: Content-Type\r\n" +
                    "Connection: close\r\n\r\n";
                byte[] b = Encoding.ASCII.GetBytes(resp);
                stream.Write(b, 0, b.Length);
                return;
            }

            // GET /api/server-info
            if (pathname == "/api/server-info" && method == "GET")
            {
                List<LanCandidate> ips = GetLanIps();
                string lanIp = ips.Count > 0 ? ips[0].Ip : "127.0.0.1";
                List<object> ipList = new List<object>();
                foreach (LanCandidate c in ips)
                {
                    ipList.Add(new Dictionary<string, object> { { "interface", c.InterfaceName }, { "ip", c.Ip } });
                }
                bool defaultActive = _defaultRoom != null && Convert.ToBoolean(_defaultRoom["is_active"]);
                SendJson(stream, 200, "OK", new Dictionary<string, object>
                {
                    { "mode", "local" },
                    { "lanIp", lanIp },
                    { "allLanIps", ipList },
                    { "port", _activePort },
                    { "joinBaseUrl", "http://" + lanIp + ":" + _activePort },
                    { "defaultRoomCode", defaultActive ? _defaultRoom["password"] : null },
                    { "defaultRoomId", defaultActive ? _defaultRoom["id"] : null }
                });
                return;
            }

            // POST /api/rooms
            if (pathname == "/api/rooms" && method == "POST")
            {
                Dictionary<string, object> body;
                try { body = ParseJsonObject(bodyBytes); }
                catch { SendJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "error", "Invalid JSON body" } }); return; }

                string pw = GetString(body, "password");
                string ownerId = GetString(body, "owner_id");
                Dictionary<string, object> room = CreateRoomInternal(pw, ownerId);
                if (room == null) room = CreateRoomInternal(GenerateRoomCode(6), ownerId);
                SendJson(stream, 201, "Created", room);
                return;
            }

            // POST /api/rooms/join
            if (pathname == "/api/rooms/join" && method == "POST")
            {
                Dictionary<string, object> body;
                try { body = ParseJsonObject(bodyBytes); }
                catch { SendJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "error", "Invalid JSON body" } }); return; }

                string pw = GetString(body, "password").Trim().ToUpperInvariant();
                Dictionary<string, object> room = null;
                lock (_stateLock)
                {
                    string roomId;
                    if (_roomIdByPassword.TryGetValue(pw, out roomId))
                    {
                        Dictionary<string, object> found;
                        if (_roomsById.TryGetValue(roomId, out found) && Convert.ToBoolean(found["is_active"]))
                        {
                            room = new Dictionary<string, object>(found);
                        }
                    }
                }
                if (room == null)
                {
                    SendJson(stream, 404, "Not Found", new Dictionary<string, object> { { "error", "Room not found or inactive" } });
                    return;
                }

                string rid = (string)room["id"];
                string deviceId = GetString(body, "device_id");
                string deviceType = GetString(body, "device_type") == "controller" ? "controller" : "viewer";
                if (!string.IsNullOrEmpty(deviceId))
                {
                    Dictionary<string, object> participant = UpsertParticipant(rid, deviceId, deviceType);
                    BroadcastToRoom(rid, new Dictionary<string, object>
                    {
                        { "type", "participant_joined" },
                        { "roomId", rid },
                        { "participant", participant }
                    }, null);
                }
                SendJson(stream, 200, "OK", room);
                return;
            }

            // POST /api/rooms/leave
            if (pathname == "/api/rooms/leave" && method == "POST")
            {
                Dictionary<string, object> body;
                try { body = ParseJsonObject(bodyBytes); }
                catch { SendJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "error", "Invalid JSON body" } }); return; }
                string rid = GetString(body, "room_id");
                string deviceId = GetString(body, "device_id");
                if (!string.IsNullOrEmpty(rid) && !string.IsNullOrEmpty(deviceId))
                {
                    lock (_stateLock)
                    {
                        Dictionary<string, Dictionary<string, object>> map;
                        if (_participantsByRoom.TryGetValue(rid, out map)) map.Remove(deviceId);
                    }
                }
                SendJson(stream, 200, "OK", new Dictionary<string, object> { { "ok", true } });
                return;
            }

            // POST /api/rooms/end
            if (pathname == "/api/rooms/end" && method == "POST")
            {
                Dictionary<string, object> body;
                try { body = ParseJsonObject(bodyBytes); }
                catch { SendJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "error", "Invalid JSON body" } }); return; }
                string rid = GetString(body, "room_id");
                string ownerId = GetString(body, "owner_id");
                bool ok = false;
                lock (_stateLock)
                {
                    Dictionary<string, object> room;
                    if (_roomsById.TryGetValue(rid, out room))
                    {
                        string roomOwner = Convert.ToString(room["owner_id"]);
                        if (roomOwner == ownerId || roomOwner == "local-server")
                        {
                            room["is_active"] = false;
                            ok = true;
                        }
                    }
                }
                if (!ok)
                {
                    SendJson(stream, 403, "Forbidden", new Dictionary<string, object> { { "error", "Not authorized to end room" } });
                    return;
                }
                BroadcastToRoom(rid, new Dictionary<string, object>
                {
                    { "type", "room_ended" },
                    { "roomId", rid }
                }, null);
                SendJson(stream, 200, "OK", new Dictionary<string, object> { { "ok", true } });
                return;
            }

            // GET /api/rooms/{roomId}/participants
            Match pm = Regex.Match(pathname, @"^/api/rooms/([^/]+)/participants$");
            if (pm.Success && method == "GET")
            {
                string rid = pm.Groups[1].Value;
                List<object> list = new List<object>();
                lock (_stateLock)
                {
                    Dictionary<string, Dictionary<string, object>> map;
                    if (_participantsByRoom.TryGetValue(rid, out map))
                    {
                        foreach (Dictionary<string, object> p in map.Values) list.Add(p);
                    }
                }
                SendJson(stream, 200, "OK", list);
                return;
            }

            // GET/POST /api/rooms/{roomId}/state
            Match sm = Regex.Match(pathname, @"^/api/rooms/([^/]+)/state$");
            if (sm.Success)
            {
                string rid = sm.Groups[1].Value;
                if (method == "GET")
                {
                    Dictionary<string, object> roomState = null;
                    lock (_stateLock)
                    {
                        Dictionary<string, object> found;
                        if (_stateByRoom.TryGetValue(rid, out found)) roomState = new Dictionary<string, object>(found);
                    }
                    if (roomState == null)
                    {
                        SendJson(stream, 404, "Not Found", new Dictionary<string, object> { { "error", "Room state not found" } });
                        return;
                    }
                    SendJson(stream, 200, "OK", roomState);
                    return;
                }
                if (method == "POST")
                {
                    Dictionary<string, object> body;
                    try { body = ParseJsonObject(bodyBytes); }
                    catch { SendJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "error", "Invalid JSON body" } }); return; }
                    string ownerId = GetString(body, "owner_id");
                    Dictionary<string, object> updated = null;
                    int status = 200;
                    lock (_stateLock)
                    {
                        Dictionary<string, object> room;
                        Dictionary<string, object> existing;
                        if (!_stateByRoom.TryGetValue(rid, out existing) || !_roomsById.TryGetValue(rid, out room))
                        {
                            status = 404;
                        }
                        else
                        {
                            string roomOwner = Convert.ToString(room["owner_id"]);
                            if (roomOwner != ownerId && roomOwner != "local-server")
                            {
                                status = 403;
                            }
                            else
                            {
                                updated = new Dictionary<string, object>(existing);
                                object updatesObj;
                                if (body.TryGetValue("updates", out updatesObj) && updatesObj is Dictionary<string, object>)
                                {
                                    foreach (KeyValuePair<string, object> kv in (Dictionary<string, object>)updatesObj)
                                    {
                                        updated[kv.Key] = kv.Value;
                                    }
                                }
                                updated["room_id"] = rid;
                                updated["updated_at"] = DateTime.UtcNow.ToString("o");
                                _stateByRoom[rid] = updated;
                            }
                        }
                    }
                    if (status == 404) { SendJson(stream, 404, "Not Found", new Dictionary<string, object> { { "error", "Room state not found" } }); return; }
                    if (status == 403) { SendJson(stream, 403, "Forbidden", new Dictionary<string, object> { { "error", "Not authorized to update state" } }); return; }

                    BroadcastToRoom(rid, new Dictionary<string, object>
                    {
                        { "type", "room_state" },
                        { "roomId", rid },
                        { "state", updated }
                    }, null);
                    SendJson(stream, 200, "OK", new Dictionary<string, object> { { "ok", true }, { "state", updated } });
                    return;
                }
            }

            if (pathname.StartsWith("/api/"))
            {
                SendJson(stream, 404, "Not Found", new Dictionary<string, object> { { "error", "Unknown API endpoint" } });
                return;
            }

            // Static file serving + SPA fallback
            string rel = pathname == "/" ? "index.html" : pathname.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
            string resolved = Path.GetFullPath(Path.Combine(_distDir, rel));
            if (!resolved.StartsWith(_distDir, StringComparison.OrdinalIgnoreCase))
            {
                SendText(stream, 403, "Forbidden", "Forbidden");
                return;
            }

            if (File.Exists(resolved))
            {
                string cacheControl = pathname.StartsWith("/assets/")
                    ? "public, max-age=31536000, immutable"
                    : (pathname == "/" || pathname == "/index.html" || pathname == "/sw.js")
                        ? "no-store"
                        : "no-cache";
                SendFile(stream, resolved, cacheControl);
                return;
            }

            if (pathname.StartsWith("/assets/") || pathname.StartsWith("/exports/") || !string.IsNullOrEmpty(Path.GetExtension(pathname)))
            {
                SendText(stream, 404, "Not Found", "Not found");
                return;
            }

            SendFile(stream, Path.Combine(_distDir, "index.html"), "no-store");
        }

        private static void SendJson(NetworkStream stream, int code, string reason, object payload)
        {
            byte[] body = Encoding.UTF8.GetBytes(NewJson().Serialize(payload));
            string headers = "HTTP/1.1 " + code + " " + reason + "\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: no-store\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                "Access-Control-Allow-Headers: Content-Type\r\n" +
                "Connection: close\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(headers);
            stream.Write(hb, 0, hb.Length);
            stream.Write(body, 0, body.Length);
        }

        private static void SendText(NetworkStream stream, int code, string reason, string text)
        {
            byte[] body = Encoding.UTF8.GetBytes(text);
            string headers = "HTTP/1.1 " + code + " " + reason + "\r\n" +
                "Content-Type: text/plain; charset=utf-8\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Connection: close\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(headers);
            stream.Write(hb, 0, hb.Length);
            stream.Write(body, 0, body.Length);
        }

        private static void SendFile(NetworkStream stream, string filePath, string cacheControl)
        {
            string ext = Path.GetExtension(filePath);
            string mime;
            if (!MimeTypes.TryGetValue(ext, out mime)) mime = "application/octet-stream";
            byte[] body = File.ReadAllBytes(filePath);
            string headers = "HTTP/1.1 200 OK\r\n" +
                "Content-Type: " + mime + "\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: " + cacheControl + "\r\n" +
                "Connection: close\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(headers);
            stream.Write(hb, 0, hb.Length);
            stream.Write(body, 0, body.Length);
        }

        private void HandleWebSocket(TcpClient tcp, NetworkStream stream, Dictionary<string, string> headers, byte[] initialData)
        {
            string key;
            if (!headers.TryGetValue("Sec-WebSocket-Key", out key) || string.IsNullOrEmpty(key)) return;

            string accept;
            using (SHA1 sha = SHA1.Create())
            {
                accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + WsGuid)));
            }

            string handshake =
                "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
            byte[] hsBytes = Encoding.ASCII.GetBytes(handshake);
            stream.Write(hsBytes, 0, hsBytes.Length);

            tcp.ReceiveTimeout = 0; // Keep WebSocket alive; client pings every 25s
            WsClient client = new WsClient();
            client.Tcp = tcp;
            client.Stream = stream;

            MemoryStream pending = new MemoryStream();
            if (initialData != null && initialData.Length > 0) pending.Write(initialData, 0, initialData.Length);

            MemoryStream fragmentStream = null;
            int fragmentOpcode = -1;
            byte[] readBuf = new byte[4096];

            try
            {
                while (_running)
                {
                    byte[] data = pending.ToArray();
                    int consumed = 0;

                    while (data.Length - consumed >= 2)
                    {
                        byte b0 = data[consumed];
                        byte b1 = data[consumed + 1];
                        bool fin = (b0 & 0x80) != 0;
                        int opcode = b0 & 0x0F;
                        bool masked = (b1 & 0x80) != 0;
                        long payloadLen = b1 & 0x7F;
                        int offset = consumed + 2;

                        if (payloadLen == 126)
                        {
                            if (data.Length - offset < 2) break;
                            payloadLen = (data[offset] << 8) | data[offset + 1];
                            offset += 2;
                        }
                        else if (payloadLen == 127)
                        {
                            if (data.Length - offset < 8) break;
                            long big = 0;
                            for (int i = 0; i < 8; i++) big = (big << 8) | data[offset + i];
                            if (big < 0 || big > MaxWsPayload) return;
                            payloadLen = big;
                            offset += 8;
                        }

                        if (payloadLen > MaxWsPayload) return;
                        int maskLen = masked ? 4 : 0;
                        if (data.Length - offset < maskLen + payloadLen) break;

                        byte[] payload = new byte[payloadLen];
                        if (masked)
                        {
                            byte m0 = data[offset], m1 = data[offset + 1], m2 = data[offset + 2], m3 = data[offset + 3];
                            int pStart = offset + 4;
                            for (int i = 0; i < payloadLen; i++)
                            {
                                int m = (i & 3);
                                byte mk = m == 0 ? m0 : (m == 1 ? m1 : (m == 2 ? m2 : m3));
                                payload[i] = (byte)(data[pStart + i] ^ mk);
                            }
                        }
                        else
                        {
                            Array.Copy(data, offset, payload, 0, (int)payloadLen);
                        }

                        consumed = offset + maskLen + (int)payloadLen;

                        if (opcode == 0x8)
                        {
                            SendWsFrame(client, 0x8, new byte[0]);
                            return;
                        }
                        if (opcode == 0x9)
                        {
                            SendWsFrame(client, 0xA, payload);
                            continue;
                        }
                        if (opcode == 0xA) continue;

                        if (opcode == 0x1 || opcode == 0x0)
                        {
                            if (opcode == 0x1)
                            {
                                fragmentOpcode = 0x1;
                                fragmentStream = new MemoryStream();
                                fragmentStream.Write(payload, 0, payload.Length);
                            }
                            else if (fragmentOpcode == 0x1 && fragmentStream != null)
                            {
                                fragmentStream.Write(payload, 0, payload.Length);
                            }

                            if (fin && fragmentOpcode == 0x1 && fragmentStream != null)
                            {
                                string text = Encoding.UTF8.GetString(fragmentStream.ToArray());
                                fragmentStream = null;
                                fragmentOpcode = -1;
                                HandleWsMessage(client, text);
                            }
                        }
                    }

                    // Keep unconsumed bytes for next read
                    byte[] rem = new byte[data.Length - consumed];
                    if (rem.Length > 0) Array.Copy(data, consumed, rem, 0, rem.Length);
                    pending = new MemoryStream();
                    if (rem.Length > 0) pending.Write(rem, 0, rem.Length);

                    int r = stream.Read(readBuf, 0, readBuf.Length);
                    if (r <= 0) break;
                    pending.Write(readBuf, 0, r);
                }
            }
            catch
            {
                // Client disconnected
            }
            finally
            {
                DetachClient(client);
            }
        }

        private void HandleWsMessage(WsClient client, string rawText)
        {
            Dictionary<string, object> msg;
            try
            {
                msg = NewJson().DeserializeObject(rawText) as Dictionary<string, object>;
            }
            catch
            {
                return;
            }
            if (msg == null) return;
            string type = GetString(msg, "type");
            if (string.IsNullOrEmpty(type)) return;

            if (type == "ping")
            {
                long ts = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
                SendWsText(client, NewJson().Serialize(new Dictionary<string, object> { { "type", "pong" }, { "ts", ts } }));
                return;
            }

            if (type == "join_room")
            {
                string rid = GetString(msg, "roomId");
                if (string.IsNullOrEmpty(rid)) return;
                DetachClient(client);
                client.RoomId = rid;
                client.DeviceId = GetString(msg, "deviceId");

                bool roomExists;
                lock (_stateLock)
                {
                    HashSet<WsClient> set;
                    if (!_socketsByRoom.TryGetValue(rid, out set))
                    {
                        set = new HashSet<WsClient>();
                        _socketsByRoom[rid] = set;
                    }
                    set.Add(client);
                    roomExists = _roomsById.ContainsKey(rid);
                }

                if (!string.IsNullOrEmpty(client.DeviceId) && roomExists)
                {
                    string role = GetString(msg, "deviceType");
                    Dictionary<string, object> participant = UpsertParticipant(rid, client.DeviceId, string.IsNullOrEmpty(role) ? "viewer" : role);
                    BroadcastToRoom(rid, new Dictionary<string, object>
                    {
                        { "type", "participant_joined" },
                        { "roomId", rid },
                        { "participant", participant }
                    }, client);
                }
                return;
            }

            string targetRoom = GetString(msg, "roomId");
            if (string.IsNullOrEmpty(targetRoom)) targetRoom = client.RoomId;
            if (string.IsNullOrEmpty(targetRoom)) return;

            if (type == "presentation_command" || type == "controller_connected" || type == "request_sync")
            {
                msg["roomId"] = targetRoom;
                BroadcastToRoom(targetRoom, msg, client);
            }
        }

        private void DetachClient(WsClient client)
        {
            if (string.IsNullOrEmpty(client.RoomId)) return;
            lock (_stateLock)
            {
                HashSet<WsClient> set;
                if (_socketsByRoom.TryGetValue(client.RoomId, out set))
                {
                    set.Remove(client);
                    if (set.Count == 0) _socketsByRoom.Remove(client.RoomId);
                }
            }
        }

        private void BroadcastToRoom(string roomId, object payload, WsClient exclude)
        {
            List<WsClient> targets = null;
            lock (_stateLock)
            {
                HashSet<WsClient> set;
                if (!_socketsByRoom.TryGetValue(roomId, out set) || set.Count == 0) return;
                targets = new List<WsClient>(set);
            }

            byte[] frame = BuildWsFrame(0x1, Encoding.UTF8.GetBytes(NewJson().Serialize(payload)));
            foreach (WsClient c in targets)
            {
                if (c == exclude) continue;
                if (!SendRawFrame(c, frame))
                {
                    DetachClient(c);
                }
            }
        }

        private static byte[] BuildWsFrame(int opcode, byte[] payload)
        {
            int len = payload.Length;
            byte[] header;
            if (len < 126)
            {
                header = new byte[2];
                header[0] = (byte)(0x80 | opcode);
                header[1] = (byte)len;
            }
            else if (len < 65536)
            {
                header = new byte[4];
                header[0] = (byte)(0x80 | opcode);
                header[1] = 126;
                header[2] = (byte)((len >> 8) & 0xFF);
                header[3] = (byte)(len & 0xFF);
            }
            else
            {
                header = new byte[10];
                header[0] = (byte)(0x80 | opcode);
                header[1] = 127;
                long l = len;
                for (int i = 0; i < 8; i++)
                {
                    header[9 - i] = (byte)((l >> (i * 8)) & 0xFF);
                }
            }
            byte[] frame = new byte[header.Length + len];
            Buffer.BlockCopy(header, 0, frame, 0, header.Length);
            if (len > 0) Buffer.BlockCopy(payload, 0, frame, header.Length, len);
            return frame;
        }

        private static bool SendRawFrame(WsClient client, byte[] frame)
        {
            try
            {
                lock (client.WriteLock)
                {
                    client.Stream.Write(frame, 0, frame.Length);
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static bool SendWsFrame(WsClient client, int opcode, byte[] payload)
        {
            return SendRawFrame(client, BuildWsFrame(opcode, payload));
        }

        private static bool SendWsText(WsClient client, string text)
        {
            return SendWsFrame(client, 0x1, Encoding.UTF8.GetBytes(text));
        }
    }
}
'@

Add-Type -TypeDefinition $source -ReferencedAssemblies "System.Web.Extensions"

$server = New-Object WorshipRuntimeLocal.LocalServer($DistDir)
$server.Start($Port, 10)

$activePort = $server.ActivePort
$roomCode = $server.DefaultRoomCode
$lanIps = [WorshipRuntimeLocal.LocalServer]::GetLanIps()
$primaryIp = if ($lanIps.Count -gt 0) { $lanIps[0].Ip } else { "127.0.0.1" }

$viewUrl = "http://localhost:$activePort/view?room=$roomCode&qr=1"
$obsUrl = "http://localhost:$activePort/view?room=$roomCode"
$phoneUrl = "http://$primaryIp`:$activePort/join/$roomCode?role=controller"

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   Worship Runtime - Offline Local Server (Zero-Install)  " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Engine       : Built-in Windows .NET (no Node.js needed)"
Write-Host "  Serving from : $DistDir"
Write-Host "  Local Room   : $roomCode (no internet / no Supabase needed)"
Write-Host "  Laptop View  : $viewUrl"
Write-Host "  OBS Source   : $obsUrl"
Write-Host "  Phone Join   : $phoneUrl" -ForegroundColor Green

if ($lanIps.Count -gt 1) {
  Write-Host "  Other LAN IPs:"
  for ($i = 1; $i -lt $lanIps.Count; $i++) {
    $alt = $lanIps[$i]
    Write-Host "    - $($alt.InterfaceName): http://$($alt.Ip):$activePort/join/$roomCode?role=controller"
  }
}

Write-Host ""
Write-Host "  Tip: Connect BOTH laptop and phone to your mixer Wi-Fi."
Write-Host "       If your phone warns 'No internet', tap Keep Wi-Fi."
Write-Host "  Press Ctrl+C or close this window to stop."
Write-Host ""

if (-not $NoOpen) {
  Start-Process $viewUrl
}

try {
  while ($true) {
    Start-Sleep -Milliseconds 500
  }
} finally {
  $server.Stop()
}
