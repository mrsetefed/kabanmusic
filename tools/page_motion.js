// Reuse the 20 ms media clock samples. A seek, a new track or a delayed tick
// starts a fresh window. A decoded buffer alone is not evidence of playback.
function sampleMotion(previous, now, time) {
  const samples = previous && now > previous.now && now-previous.now <= 125 &&
    time >= previous.time && time-previous.time < 0.18 ? previous.samples : [];
  samples.push({now,time});
  while (samples.length > 1 && samples[0].now < now-240) samples.shift();
  return samples;
}
function clockIsMoving(sample, element, id, loadAt, now) {
  if (!sample || sample.v !== element || sample.id !== id || sample.loadAt !== loadAt ||
      now-sample.now > 85 || now < sample.now || element.currentTime < sample.time ||
      element.currentTime - sample.time > 0.15) return false;
  const recent = sample.samples;
  if (recent.length < 3) return false;
  const first = recent[0];
  const elapsed = now-first.now;
  const advanced = (element.currentTime-first.time)*1000;
  const last = recent.find(item=>item.now >= now-95);
  return elapsed >= 120 && advanced >= elapsed*0.75 && advanced <= elapsed*1.35 &&
    !!last && element.currentTime-last.time >= 0.025;
}
