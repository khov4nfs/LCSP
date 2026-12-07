# Keep the marking call close to an invocation so Discovery can link the two.
def generate_marked_image(client, prompt, marker):
    image = client.responses.create(input=prompt)
    return marker.embed_watermark(image)
