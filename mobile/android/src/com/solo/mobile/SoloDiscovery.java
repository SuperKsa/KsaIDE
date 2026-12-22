package com.solo.mobile;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 局域网设备发现（纯 Java，无 Android 依赖，可在 JVM 直接跑 main 验证）。
 * 协议：广播 {"solo":"probe","v":1} 到 UDP 7789 → 桌面回 {"solo":"device",...}
 * 只依赖我们的扁平字段，嵌套数组不解析（项目数由 projectCount 给出）。
 */
public final class SoloDiscovery {
  public static final int PORT = 7789;

  public static final class Device {
    public String id = "";
    public String name = "";
    public String host = "";
    public int port = 7788;
    public int projectCount = 0;
  }

  public static List<Device> scan(int timeoutMs) {
    List<Device> found = new ArrayList<>();
    Map<String, Device> unique = new LinkedHashMap<>();
    DatagramSocket socket = null;
    try {
      socket = new DatagramSocket();
      socket.setBroadcast(true);
      socket.setSoTimeout(250);
      byte[] probe = "{\"solo\":\"probe\",\"v\":1,\"app\":\"solo-mobile\"}".getBytes("UTF-8");
      for (InetAddress target : broadcastAddresses()) {
        try {
          socket.send(new DatagramPacket(probe, probe.length, target, PORT));
        } catch (IOException ignored) {
          // 单块网卡不可广播时继续其它网卡
        }
      }
      long deadline = System.currentTimeMillis() + timeoutMs;
      byte[] buffer = new byte[4096];
      while (System.currentTimeMillis() < deadline) {
        DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
        try {
          socket.receive(packet);
        } catch (IOException timeout) {
          continue;
        }
        String payload = new String(packet.getData(), 0, packet.getLength(), "UTF-8");
        if (!payload.contains("\"solo\":\"device\"")) continue;
        Device device = parse(payload, packet.getAddress().getHostAddress());
        if (device != null && !unique.containsKey(device.id)) {
          unique.put(device.id, device);
          found.add(device);
        }
      }
    } catch (Exception error) {
      // 无网络/无广播权限：返回已发现的部分结果
    } finally {
      if (socket != null) socket.close();
    }
    return found;
  }

  static List<InetAddress> broadcastAddresses() throws Exception {
    List<InetAddress> targets = new ArrayList<>();
    targets.add(InetAddress.getByName("255.255.255.255"));
    Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
    while (interfaces.hasMoreElements()) {
      NetworkInterface network = interfaces.nextElement();
      if (!network.isUp() || network.isLoopback()) continue;
      for (InterfaceAddress address : network.getInterfaceAddresses()) {
        InetAddress broadcast = address.getBroadcast();
        if (broadcast != null && !targets.contains(broadcast)) targets.add(broadcast);
      }
    }
    return targets;
  }

  static Device parse(String payload, String fallbackHost) {
    Device device = new Device();
    device.id = stringField(payload, "id");
    if (device.id == null) return null;
    device.name = stringField(payload, "name");
    device.host = stringField(payload, "host");
    if (device.host == null || device.host.isEmpty()) device.host = fallbackHost;
    device.port = intField(payload, "port", 7788);
    device.projectCount = intField(payload, "projectCount", 0);
    return device;
  }

  static String stringField(String payload, String key) {
    String marker = "\"" + key + "\":\"";
    int start = payload.indexOf(marker);
    if (start < 0) return null;
    StringBuilder value = new StringBuilder();
    for (int i = start + marker.length(); i < payload.length(); i += 1) {
      char c = payload.charAt(i);
      if (c == '\\' && i + 1 < payload.length()) {
        value.append(payload.charAt(i + 1));
        i += 1;
        continue;
      }
      if (c == '"') break;
      value.append(c);
    }
    return value.toString();
  }

  static int intField(String payload, String key, int fallback) {
    String marker = "\"" + key + "\":";
    int start = payload.indexOf(marker);
    if (start < 0) return fallback;
    int i = start + marker.length();
    int end = i;
    while (end < payload.length() && (payload.charAt(end) == '-' || Character.isDigit(payload.charAt(end)))) end += 1;
    try {
      return Integer.parseInt(payload.substring(i, end));
    } catch (NumberFormatException error) {
      return fallback;
    }
  }

  public static String toJson(List<Device> devices) {
    StringBuilder json = new StringBuilder("[");
    for (int i = 0; i < devices.size(); i += 1) {
      Device device = devices.get(i);
      if (i > 0) json.append(',');
      json.append("{\"id\":").append(quote(device.id))
        .append(",\"name\":").append(quote(device.name))
        .append(",\"host\":").append(quote(device.host))
        .append(",\"port\":").append(device.port)
        .append(",\"projectCount\":").append(device.projectCount)
        .append(",\"projects\":[]}");
    }
    return json.append(']').toString();
  }

  public static String quote(String text) {
    StringBuilder json = new StringBuilder("\"");
    for (char c : (text == null ? "" : text).toCharArray()) {
      switch (c) {
        case '"': json.append("\\\""); break;
        case '\\': json.append("\\\\"); break;
        case '\n': json.append("\\n"); break;
        case '\r': json.append("\\r"); break;
        case '\t': json.append("\\t"); break;
        default:
          if (c < 0x20) json.append(String.format("\\u%04x", (int) c));
          else json.append(c);
      }
    }
    return json.append('"').toString();
  }

  /** JVM 自检入口：java com.solo.mobile.SoloDiscovery [timeoutMs]，打印发现到的设备 JSON。 */
  public static void main(String[] args) {
    int timeout = args.length > 0 ? Integer.parseInt(args[0]) : 1500;
    System.out.println(toJson(scan(timeout)));
  }
}
