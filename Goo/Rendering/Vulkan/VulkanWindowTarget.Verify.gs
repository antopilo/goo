package Goo

import System
import System.Collections.Generic

// One frame slot's readbacks for GOO_VK_VERIFY_TARGET.
internal unsafe sealed class VulkanTargetVerifyFrame {
    internal const PreBuffer int32 = 0
    internal const PostBuffer int32 = 1
    internal const PresentedBuffer int32 = 2

    internal let Buffers[]VkBuffer = [3]VkBuffer
    internal let Allocations[]VulkanMemoryAllocation? = [3]VulkanMemoryAllocation?
    internal var Width uint32
    internal var Height uint32
    internal var Generation uint64
    internal var FrameId uint64
    // Render target identity: -1 for the persistent target, otherwise the swapchain image index.
    internal var Key int32
    internal var Partial bool
    internal var Damage VulkanDamageRegion
    internal let Captured[]bool = [3]bool
    internal var Submitted bool
    internal var Rendered bool
}

// GOO_VK_VERIFY_TARGET=1 reads back the render target before and after every frame and reports pixels that differ
// from what Goo last rendered into the same target. Partial redraws are only correct when nothing outside the damage
// region changed between those two points; `stale` counts the pixels that did.
internal unsafe partial class VulkanWindowTarget {
    shared {
        private let VerifyTargets bool = Environment.GetEnvironmentVariable("GOO_VK_VERIFY_TARGET") == "1"
    }

    private let verifyFrames[]VulkanTargetVerifyFrame? = [2]VulkanTargetVerifyFrame?
    private let verifyLastRendered Dictionary[int32, []uint32] = Dictionary[int32, []uint32]()
    private var verifyLastGeneration uint64
    private var verifyActive VulkanTargetVerifyFrame? = nil

    private func VerifyBeginFrame(current VulkanSwapchainGeneration, slotIndex uint32) {
        verifyActive = nil
        if !VerifyTargets || current.Composition != nil
        || (current.ImageUsage & uint32(VkConstants.VK_IMAGE_USAGE_TRANSFER_SRC_BIT)) == 0u {
            return
        }
        guard let allocator = memoryAllocator else {
            return
        }
        let frame = verifyFrames[int32(slotIndex)] ?? VulkanTargetVerifyFrame()
        verifyFrames[int32(slotIndex)] = frame
        VerifyReport(frame)
        let extent = current.Extent
        if frame.Width != extent.width || frame.Height != extent.height {
            VerifyReleaseBuffers(frame)
            let size = uint64(extent.width) * uint64(extent.height) * 4uL
            for index in 0 ... 3 {
                let creation = VulkanBufferFactory.CreateMapped(
                    device,
                    dispatch,
                    allocator,
                    nil,
                    size,
                    uint32(VkConstants.VK_BUFFER_USAGE_TRANSFER_DST_BIT),
                    VulkanMemoryPolicy.HostVisibleCoherentCached
                )
                frame.Buffers[index] = creation.Buffer
                frame.Allocations[index] = creation.Allocation
            }
            frame.Width = extent.width
            frame.Height = extent.height
        }
        frame.Generation = current.Generation
        frame.FrameId = activeFrameId
        frame.Key = if current.PersistentTarget != nil {
            -1
        } else {
            int32(activeImageIndex)
        }
        frame.Partial = false
        frame.Damage = VulkanDamageRegion{}
        for index in 0 ... 3 {
            frame.Captured[index] = false
        }
        frame.Submitted = false
        verifyActive = frame
    }

    // Before the frame's pass: what the render target holds when Goo starts drawing over it.
    private func VerifyCapturePre(current VulkanSwapchainGeneration, commandBuffer VkCommandBuffer) {
        guard let frame = verifyActive else {
            return
        }
        frame.Partial = activePartialRedraw
        frame.Damage = activeDamageRegion
        if let target = current.PersistentTarget {
            if target.Layout == VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL {
                VerifyCopy(frame, VulkanTargetVerifyFrame.PreBuffer, commandBuffer, target.Image, target.Layout)
            }
        } else if current.CurrentLayout(activeImageIndex) == VkConstants.VK_IMAGE_LAYOUT_PRESENT_SRC_KHR {
            VerifyCopy(
                frame,
                VulkanTargetVerifyFrame.PreBuffer,
                commandBuffer,
                current.Image(activeImageIndex),
                VkConstants.VK_IMAGE_LAYOUT_PRESENT_SRC_KHR
            )
        }
    }

    // After the frame: the render target's new contents and the swapchain image that will be presented.
    private func VerifyCapturePost(current VulkanSwapchainGeneration, commandBuffer VkCommandBuffer) {
        guard let frame = verifyActive else {
            return
        }
        frame.Rendered = lastDamageResult != DamageResult.PresentOnly
        if let target = current.PersistentTarget {
            VerifyCopy(
                frame,
                VulkanTargetVerifyFrame.PostBuffer,
                commandBuffer,
                target.Image,
                VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL
            )
        }
        VerifyCopy(
            frame,
            VulkanTargetVerifyFrame.PresentedBuffer,
            commandBuffer,
            current.Image(activeImageIndex),
            VkConstants.VK_IMAGE_LAYOUT_PRESENT_SRC_KHR
        )
        var barrier = VkMemoryBarrier2{
            sType: VkStructureType(1000314000),
            srcStageMask: VkConstants.VK_PIPELINE_STAGE_2_ALL_TRANSFER_BIT,
            srcAccessMask: VkConstants.VK_ACCESS_2_TRANSFER_WRITE_BIT,
            dstStageMask: VkPipelineStageFlags2(16384L),
            dstAccessMask: VkAccessFlags2(8192L),
        }
        var dependency = VkDependencyInfo{
            sType: VkConstants.VK_STRUCTURE_TYPE_DEPENDENCY_INFO,
            memoryBarrierCount: 1u,
            pMemoryBarriers: &barrier,
        }
        let pipelineBarrier = dispatch.vkCmdPipelineBarrier2
        pipelineBarrier(commandBuffer, &dependency)
    }

    private func VerifyMarkSubmitted() {
        if let frame = verifyActive {
            frame.Submitted = true
            verifyActive = nil
        }
    }

    private func VerifyCopy(
        frame VulkanTargetVerifyFrame,
        buffer int32,
        commandBuffer VkCommandBuffer,
        image VkImage,
        layout VkImageLayout
    ) {
        let pipelineBarrier = dispatch.vkCmdPipelineBarrier2
        if layout != VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL {
            VulkanTransitions.RecordImage(
                commandBuffer,
                pipelineBarrier,
                image,
                VulkanTransitions.ColorSubresourceRange(),
                layout,
                VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
                VkConstants.VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT,
                VkConstants.VK_ACCESS_2_TRANSFER_WRITE_BIT,
                VkConstants.VK_PIPELINE_STAGE_2_ALL_TRANSFER_BIT,
                VkConstants.VK_ACCESS_2_TRANSFER_READ_BIT
            )
        }
        EnsureReadbackDispatch().CopyImageToBuffer(
            commandBuffer,
            image,
            VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
            frame.Buffers[buffer],
            VkBufferImageCopy{
                imageSubresource: VkImageSubresourceLayers{
                    aspectMask: uint32(VkConstants.VK_IMAGE_ASPECT_COLOR_BIT),
                    layerCount: 1u
                },
                imageExtent: VkExtent3D{width: frame.Width, height: frame.Height, depth: 1u},
            }
        )
        if layout != VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL {
            VulkanTransitions.RecordImage(
                commandBuffer,
                pipelineBarrier,
                image,
                VulkanTransitions.ColorSubresourceRange(),
                VkConstants.VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
                layout,
                VkConstants.VK_PIPELINE_STAGE_2_ALL_TRANSFER_BIT,
                VkConstants.VK_ACCESS_2_NONE,
                VkConstants.VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT,
                VkConstants.VK_ACCESS_2_NONE
            )
        }
        frame.Captured[buffer] = true
    }

    // Runs once the slot's previous submission completed; frames are reported in submission order.
    private func VerifyReport(frame VulkanTargetVerifyFrame) {
        if !frame.Submitted {
            return
        }
        frame.Submitted = false
        if frame.Generation != verifyLastGeneration {
            verifyLastRendered.Clear()
            verifyLastGeneration = frame.Generation
        }
        let count = int32(frame.Width * frame.Height)
        let persistent = frame.Key < 0
        let afterBuffer = if persistent {
            VulkanTargetVerifyFrame.PostBuffer
        } else {
            VulkanTargetVerifyFrame.PresentedBuffer
        }
        if !frame.Captured[afterBuffer] {
            return
        }
        let after = ReadOnlySpan[uint32](frame.Allocations[afterBuffer]!!.mapped, count)
        let targetName = if persistent {
            "persistent"
        } else {
            "image" + frame.Key.ToString()
        }
        let partial = if frame.Partial {
            1
        } else {
            0
        }
        let damage = frame.Damage
        var line = "[goo.vk.verify] frame=${frame.FrameId} target=$targetName rendered=${if frame.Rendered { 1 } else { 0 }}"
        + " partial=$partial damage=${damage.X},${damage.Y},${damage.Width}x${damage.Height}"
        // A frame that only presents relies on the target already holding the scene, like a partial redraw of nothing.
        let checkedBuffer = if frame.Rendered {
            VulkanTargetVerifyFrame.PreBuffer
        } else {
            afterBuffer
        }
        if frame.Captured[checkedBuffer] {
            let before = ReadOnlySpan[uint32](frame.Allocations[checkedBuffer]!!.mapped, count)
            if verifyLastRendered.TryGetValue(frame.Key, out let expected) {
                line = line + VerifyCompare(frame, before, ReadOnlySpan[uint32](expected))
                if !persistent && !before.SequenceEqual(ReadOnlySpan[uint32](expected)) {
                    for entry in verifyLastRendered {
                        if before.SequenceEqual(ReadOnlySpan[uint32](entry.Value)) {
                            line = line + " holds=image" + entry.Key.ToString()
                        }
                    }
                }
            } else {
                line = line + " pre=unknown"
            }
        } else {
            line = line + " pre=none"
        }
        if persistent && frame.Captured[VulkanTargetVerifyFrame.PresentedBuffer] {
            let presented = ReadOnlySpan[uint32](
                frame.Allocations[VulkanTargetVerifyFrame.PresentedBuffer]!!.mapped,
                count
            )
            let presentedDiff = if presented.SequenceEqual(after) {
                0
            } else {
                1
            }
            line = line + " presented-diff=$presentedDiff"
        }
        Console.WriteLine(line)
        if frame.Rendered {
            if !verifyLastRendered.TryGetValue(frame.Key, out var stored) || stored.Length != count {
                stored = [count]uint32
                verifyLastRendered[frame.Key] = stored
            }
            after.CopyTo(Span[uint32](stored))
        }
    }

    private func VerifyCompare(
        frame VulkanTargetVerifyFrame,
        before ReadOnlySpan[uint32],
        expected ReadOnlySpan[uint32]
    ) string {
        if before.SequenceEqual(expected) {
            return " changed=0 stale=0"
        }
        let width = int32(frame.Width)
        var changed = 0
        var stale = 0
        var minX = width
        var minY = int32(frame.Height)
        var maxX = -1
        var maxY = -1
        for index in 0 ... before.Length {
            if before[index] == expected[index] {
                continue
            }
            changed++
            let x = index % width
            let y = index / width
            if x < minX {
                minX = x
            }
            if y < minY {
                minY = y
            }
            if x > maxX {
                maxX = x
            }
            if y > maxY {
                maxY = y
            }
            let damage = frame.Damage
            if x < damage.X || y < damage.Y || x >= damage.X + damage.Width || y >= damage.Y + damage.Height {
                stale++
            }
        }
        let reported = if frame.Partial || !frame.Rendered {
            stale
        } else {
            0
        }
        return " changed=$changed stale=$reported outside=$stale bbox=$minX,$minY,${maxX - minX + 1}x${maxY - minY + 1}"
    }

    private func VerifyReleaseBuffers(frame VulkanTargetVerifyFrame) {
        let destroyBuffer = dispatch.vkDestroyBuffer
        for index in 0 ... 3 {
            if frame.Buffers[index] != VkBuffer.Null {
                destroyBuffer(device, frame.Buffers[index], nil)
                frame.Buffers[index] = VkBuffer.Null
            }
            if let allocation = frame.Allocations[index] {
                frame.Allocations[index] = nil
                memoryAllocator?.Release(allocation)
            }
        }
        frame.Width = 0u
        frame.Height = 0u
    }

    private func ReleaseVerifyFrames() {
        for index in 0 ... 2 {
            if let frame = verifyFrames[index] {
                verifyFrames[index] = nil
                try {
                    VerifyReleaseBuffers(frame)
                } catch (cleanup Exception) { }
            }
        }
        verifyActive = nil
        verifyLastRendered.Clear()
    }
}
