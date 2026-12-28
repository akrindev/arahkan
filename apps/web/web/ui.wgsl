// Quota meter fill shader for the WebGPU path. The host falls back to
// Canvas 2D when WebGPU is unavailable; both draw the same proportion.
struct Uniforms {
  fraction: f32,
  _pad: f32,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

@vertex
fn vertex_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  return vec4<f32>(positions[index], 0.0, 1.0);
}

@fragment
fn fragment_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let filled = vec4<f32>(0.043, 0.361, 0.678, 1.0);
  let empty = vec4<f32>(0.957, 0.965, 0.973, 1.0);
  return select(empty, filled, position.x < uniforms.fraction);
}
