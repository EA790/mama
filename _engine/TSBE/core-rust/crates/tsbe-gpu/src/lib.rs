//! Thin GPU capability probe and format utility.
//!
//! Phase A1 Renderer Unification:
//! The C++ renderer (`render-cpp`: Vulkan 1.1 core + optional 1.3 extensions ->
//! OpenGL 3.2 -> GLES 3.0 -> Software PBR) is the sole authoritative renderer.
//! Duplicate WGSL scene shaders and full-frame wgpu drawing paths were removed
//! from this crate so TSBE maintains one rendering source of truth.

use tsbe_core::math::Mat4;
use tsbe_core::Vec3;

/// Shared colour target format convention (RGBA8 sRGB).
pub const COLOR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8UnormSrgb;
/// Shared depth target format convention (32-bit float).
pub const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;

/// Authoritative backend fallback order mirrored with `render-cpp/include/tsbe/gpu.hpp`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RenderBackendTier {
    /// Vulkan 1.1 core with optional 1.3 extensions (dynamic rendering / sync2).
    Vulkan13,
    /// Mandatory Vulkan 1.1 core baseline (broad Android Mali-G57 + desktop).
    Vulkan11,
    /// Desktop OpenGL 3.2 fallback.
    OpenGl32,
    /// Mobile / embedded GLES 3.0 fallback.
    Gles30,
    /// Headless golden-image Software PBR reference.
    SoftwarePbr,
}

impl RenderBackendTier {
    /// Returns the strict fallback chain from highest-priority GPU to CPU oracle.
    pub const fn fallback_order() -> [Self; 5] {
        [
            Self::Vulkan13,
            Self::Vulkan11,
            Self::OpenGl32,
            Self::Gles30,
            Self::SoftwarePbr,
        ]
    }

    /// Human-readable backend identifier.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Vulkan13 => "Vulkan 1.1 (+1.3 ext)",
            Self::Vulkan11 => "Vulkan 1.1",
            Self::OpenGl32 => "OpenGL 3.2",
            Self::Gles30 => "GLES 3.0",
            Self::SoftwarePbr => "Software PBR",
        }
    }
}

/// Summary returned by [`probe_adapter`] when inspecting host GPU hardware.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AdapterSummary {
    /// Reported GPU adapter name, or empty when none is available.
    pub name: String,
    /// Reported wgpu backend string (e.g. `"Vulkan"`, `"Gl"`, `"None"`).
    pub backend: String,
    /// Recommended TSBE authoritative tier for `render-cpp`.
    pub recommended_tier: Option<RenderBackendTier>,
    /// Explicit reason when no hardware adapter could be enumerated.
    pub reason: String,
}

/// Probes host GPU adapters without creating a window or render pipeline.
///
/// Returns an [`AdapterSummary`] describing the best hardware tier or the
/// explicit fallback reason when running on a headless machine.
pub fn probe_adapter() -> AdapterSummary {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::all();
    let instance = wgpu::Instance::new(descriptor);

    let adapter = match pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
        power_preference: wgpu::PowerPreference::LowPower,
        force_fallback_adapter: false,
        compatible_surface: None,
        apply_limit_buckets: false,
    })) {
        Ok(adapter) => adapter,
        Err(error) => {
            return AdapterSummary {
                name: String::new(),
                backend: "None".to_string(),
                recommended_tier: Some(RenderBackendTier::SoftwarePbr),
                reason: format!("no GPU adapter ({error}); deferring to C++ Software PBR"),
            };
        }
    };

    let info = adapter.get_info();
    let tier = match info.backend {
        wgpu::Backend::Vulkan => RenderBackendTier::Vulkan11,
        wgpu::Backend::Gl => RenderBackendTier::OpenGl32,
        _ => RenderBackendTier::SoftwarePbr,
    };
    AdapterSummary {
        name: info.name,
        backend: format!("{:?}", info.backend),
        recommended_tier: Some(tier),
        reason: String::new(),
    }
}

/// Camera math helper used when packing `TsbeCameraPacket` for `render-cpp`.
#[derive(Clone, Copy, Debug)]
pub struct Camera {
    /// Camera eye position in world space.
    pub eye: Vec3,
    /// Look-at target in world space.
    pub target: Vec3,
    /// World up axis.
    pub up: Vec3,
    /// Vertical field of view in radians.
    pub fov: f64,
}

impl Default for Camera {
    fn default() -> Self {
        Self::looking_at(Vec3::new(0.0, 2.0, 7.0), Vec3::ZERO)
    }
}

impl Camera {
    /// Builds a perspective camera looking at `target` from `eye`.
    pub fn looking_at(eye: Vec3, target: Vec3) -> Self {
        Self {
            eye,
            target,
            up: Vec3::new(0.0, 1.0, 0.0),
            fov: 60.0_f64.to_radians(),
        }
    }

    /// Computes the column-major view-projection matrix matching `render-cpp`.
    pub fn view_projection(&self, aspect: f64, near: f64, far: f64) -> Mat4 {
        let projection = Mat4::perspective(self.fov, aspect, near, far);
        let view = Mat4::look_at(self.eye, self.target, self.up);
        projection.multiply(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_order_matches_authoritative_cpp_chain() {
        let chain = RenderBackendTier::fallback_order();
        assert_eq!(chain[0], RenderBackendTier::Vulkan13);
        assert_eq!(chain[1], RenderBackendTier::Vulkan11);
        assert_eq!(chain[2], RenderBackendTier::OpenGl32);
        assert_eq!(chain[3], RenderBackendTier::Gles30);
        assert_eq!(chain[4], RenderBackendTier::SoftwarePbr);
    }

    #[test]
    fn probe_adapter_never_panics_and_reports_explicit_tier() {
        let summary = probe_adapter();
        assert!(summary.recommended_tier.is_some());
        if summary.name.is_empty() {
            assert!(!summary.reason.is_empty());
            assert_eq!(summary.recommended_tier, Some(RenderBackendTier::SoftwarePbr));
        }
    }

    #[test]
    fn camera_default_view_projection_is_finite() {
        let cam = Camera::default();
        let vp = cam.view_projection(16.0 / 9.0, 0.05, 200.0);
        assert!(vp.m.iter().all(|v| v.is_finite()));
    }
}
