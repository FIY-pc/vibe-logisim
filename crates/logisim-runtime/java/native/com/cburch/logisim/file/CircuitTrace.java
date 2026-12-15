package com.cburch.logisim.file;

import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.Value;
import java.util.*;
import org.w3c.dom.*;

/** Captures settled command/tick boundaries independently of screen rendering. */
final class CircuitTrace {
    private static final int LIMIT = 512;
    private final List<String> keys = new ArrayList<>();
    private final List<Component> components = new ArrayList<>();
    private final List<Integer> ports = new ArrayList<>();
    private final Deque<Sample> samples = new ArrayDeque<>();
    private String id = UUID.randomUUID().toString();
    private long sequence;
    private boolean recording;
    /** What the last frame carried: its waveform id, sample count and recording flag. */
    private String sentId;
    private long sentSequence;
    private boolean sentRecording;
    private record Sample(long sequence, long tick, String cause, List<String> values) { }

    void configure(String selection, Map<String, Component> available) {
        List<String> nextKeys = new ArrayList<>();
        List<Component> nextComponents = new ArrayList<>();
        List<Integer> nextPorts = new ArrayList<>();
        if (!selection.isEmpty()) for (String key : selection.split(",", -1)) {
            String[] parts = key.split(":", -1);
            if (parts.length != 2) throw new SessionError("TRACE_PORT", "Select a component port");
            Component c = available.get(parts[0]);
            int port = Integer.parseInt(parts[1]);
            if (c == null || port < 0 || port >= c.getEnds().size() || nextKeys.contains(key))
                throw new SessionError("TRACE_CHANGED", "Signal selection changed; select it again");
            nextKeys.add(key); nextComponents.add(c); nextPorts.add(port);
            if (nextKeys.size() > 32) throw new SessionError("TRACE_LIMIT", "Watch at most 32 signals");
        }
        keys.clear(); keys.addAll(nextKeys);
        components.clear(); components.addAll(nextComponents);
        ports.clear(); ports.addAll(nextPorts);
        reset(); recording = !keys.isEmpty();
    }
    /** Same run only. Bind the selection against the restored instance
     * before accepting its bounded, contiguous sample history. */
    void restore(Element saved, Map<String, Component> available, long ticks) {
        configure(saved.getAttribute("signals"), available);
        // The handover packs samples without separators. Check each port
        // independently before splitting, even if the total width matches.
        int[] ends = new int[keys.size()];
        int length = 0;
        StringJoiner widths = new StringJoiner(",");
        for (int i = 0; i < components.size(); i++) {
            int width = components.get(i).getEnd(ports.get(i)).getWidth().getWidth();
            if (width < 1 || width > 32)
                throw new IllegalArgumentException("Invalid signal width");
            widths.add(Integer.toString(width));
            length += width;
            ends[i] = length;
        }
        if (saved.hasAttribute("widths") ? !widths.toString().equals(saved.getAttribute("widths"))
                : length != keys.size())
            throw new IllegalArgumentException("Signal width changed");
        id = UUID.fromString(saved.getAttribute("id")).toString();
        recording = Boolean.parseBoolean(saved.getAttribute("recording"));
        long total = Long.parseLong(saved.getAttribute("total"));
        NodeList rows = saved.getElementsByTagName("sample");
        if (total < 0 || rows.getLength() != Math.min(total, LIMIT)
                // Reset clears a stopped history but keeps the selection.
                || (keys.isEmpty() ? recording || total != 0 : recording && total == 0))
            throw new IllegalArgumentException("Incomplete waveform");
        sequence = total - rows.getLength();
        long previous = 0;
        for (int i = 0; i < rows.getLength(); i++) {
            Element row = (Element) rows.item(i);
            long tick = Long.parseLong(row.getAttribute("tick"));
            String cause = row.getAttribute("cause");
            String bits = row.getAttribute("values");
            if (Long.parseLong(row.getAttribute("sequence")) != sequence
                    || tick < previous || tick > ticks || bits.length() != length
                    || !bits.matches("[01xE]+")
                    || !(sequence == 0 ? cause.equals("start") || (cause.equals("reset") && tick == 0)
                        : Set.of("tick", "input", "inputs", "poke").contains(cause)))
                throw new IllegalArgumentException("Invalid waveform sample");
            List<String> values = new ArrayList<>(ends.length);
            int start = 0;
            for (int end : ends) {
                values.add(bits.substring(start, end));
                start = end;
            }
            samples.addLast(new Sample(sequence++, tick, cause, values));
            previous = tick;
        }
    }

    void clear() { keys.clear(); components.clear(); ports.clear(); reset(); recording = false; }
    void reset() { samples.clear(); sequence = 0; id = UUID.randomUUID().toString(); }
    void stop() { recording = false; }
    void capture(CircuitState state, long ticks, String cause) {
        if (!recording) return;
        List<String> values = new ArrayList<>();
        for (int i = 0; i < components.size(); i++) {
            Value v = state.getValue(components.get(i).getEnd(ports.get(i)).getLocation());
            values.add(v.toDisplayString(2).replace(" ", ""));
        }
        samples.addLast(new Sample(sequence++, ticks, cause, values));
        if (samples.size() > LIMIT) samples.removeFirst();
    }
    /**
     * The waveform for the next frame: null when nothing changed since the last
     * one; a new waveform, or any waveform when {@code full}, with its signals
     * and every kept sample; otherwise only the samples taken since.
     */
    Element element(Document doc, boolean full) {
        boolean whole = full || !id.equals(sentId);
        if (!whole && sentSequence == sequence && sentRecording == recording) return null;
        Element trace = doc.createElement("trace");
        trace.setAttribute("id", id); trace.setAttribute("recording", String.valueOf(recording));
        trace.setAttribute("total", String.valueOf(sequence));
        trace.setAttribute("dropped", String.valueOf(sequence - samples.size()));
        trace.setAttribute("full", String.valueOf(whole));
        if (whole) for (int i = 0; i < keys.size(); i++) {
            Element signal = doc.createElement("signal");
            signal.setAttribute("key", keys.get(i));
            signal.setAttribute("width", String.valueOf(components.get(i).getEnd(ports.get(i)).getWidth().getWidth()));
            trace.appendChild(signal);
        }
        long from = whole ? 0 : sentSequence;
        sentId = id; sentSequence = sequence; sentRecording = recording;
        for (Sample s : samples) {
            if (s.sequence < from) continue;
            Element sample = doc.createElement("sample");
            sample.setAttribute("sequence", String.valueOf(s.sequence));
            sample.setAttribute("tick", String.valueOf(s.tick)); sample.setAttribute("cause", s.cause);
            sample.setTextContent(String.join("|", s.values)); trace.appendChild(sample);
        }
        return trace;
    }
}
