// Frozen C-ABI v1.0 C# P/Invoke bindings for tsbe-native (Desktop + Android NativeAOT/Mono).
// Matches _engine/TSBE/core-rust/crates/tsbe-native/include/tsbe_native.h byte-for-byte.

using System;
using System.Runtime.InteropServices;

namespace Tsbe.Native
{
    public static class TsbeAbiConstants
    {
        public const uint FramePacketMagic = 0x54534245u;
        public const uint FramePacketVersion = 1u;
        public const uint AbiVersion = 0x00010000u; // v1.0.0 frozen
    }

    [StructLayout(LayoutKind.Sequential, Pack = 16)]
    public unsafe struct TsbeCameraPacket
    {
        public fixed float ViewProjection[16];
        public fixed float Eye[4];
        public uint ViewportWidth;
        public uint ViewportHeight;
        public float NearPlane;
        public float FarPlane;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 16)]
    public unsafe struct TsbeMeshInstancePacket
    {
        public uint NodeId;
        public uint MeshIndex;
        public uint BoneOffset;
        public uint BoneCount;
        public fixed float Model[16];
        public fixed float Albedo[4];
        public fixed float Params[4];
    }

    [StructLayout(LayoutKind.Sequential, Pack = 16)]
    public unsafe struct TsbeBoneMatrixPacket
    {
        public fixed float Matrix[16];
    }

    [StructLayout(LayoutKind.Sequential, Pack = 16)]
    public unsafe struct TsbePbrLightPacket
    {
        public uint Kind;
        public uint Enabled;
        public uint CastShadow;
        public uint Reserved;
        public fixed float PositionOrDir[4];
        public fixed float ColorIntensity[4];
    }

    [StructLayout(LayoutKind.Sequential, Pack = 16)]
    public unsafe struct TsbeUiQuadPacket
    {
        public fixed float Rect[4];
        public fixed float Color[4];
        public float CornerRadius;
        public uint ZOrder;
        public uint Kind;
        public uint Flags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TsbeByteSlice
    {
        public IntPtr Ptr;
        public UIntPtr Len;
        public UIntPtr Cap;
    }

    public static partial class TsbeNative
    {
        private const string LibName = "tsbe_native";

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern uint tsbe_abi_version();

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern void tsbe_worker_start();

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern int tsbe_audio_pull_stereo(
            [Out] float[] outInterleaved,
            UIntPtr frameCount);

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern int tsbe_anim_eval_blend_space_2d(
            float x,
            float y,
            [Out] float[] outParams4);

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern IntPtr tsbe_content_validate_story_json(
            [MarshalAs(UnmanagedType.LPUTF8Str)] string storyJson);

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern uint tsbe_sim_hex_war_run(ulong seed, uint maxTicks);

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern int tsbe_frame_packet_validate(IntPtr ptr, UIntPtr len);

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern void tsbe_free_bytes(TsbeByteSlice slice);

        [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
        public static extern void tsbe_free_string(IntPtr pointer);
    }
}
